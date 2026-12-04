import { OAuth } from '../../src/oauth.ts'
import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'

// The reference PDS's rate limits, on with PDS_RATE_LIMITS_ENABLED. They need `ratelimits` in the candidate's services,
// and a run of their own: every other scenario calls from one address, which the global limit of 3000 calls in 5 minutes
// would stop. Each scenario calls through X-Forwarded-For from addresses of its own, which a PDS believes from a proxy
// on its private network, as ditto is.

const needs = { needs: ['ratelimits' as const] }
const oauthNeeds = { needs: ['ratelimits' as const, 'oauth' as const] }

/** A documentation address no other scenario uses. */
const address = () => `2001:db8::${Math.floor(Math.random() * 0xffff).toString(16)}:${Math.floor(Math.random() * 0xffff).toString(16)}`
const from = (ip: string) => ({ 'x-forwarded-for': ip })

const SESSION = 'com.atproto.server.createSession'

/** Signs in through OAuth with this password, from the client's address. Whether the server gave a code. */
async function oauthSignIn(t: Context, client: OAuth, account: Session, password: string) {
  const { requestUri } = await client.par(account, {}, { setup: true })
  if (!requestUri) return false
  try {
    return !!(await client.authorize({ ...account, password }, requestUri)).code
  } catch {
    return false
  }
}

export default suite('server.ratelimits', [
  sad(
    'createSession allows 30 attempts in 5 minutes for an identifier from one address',
    async (t) => {
      const s = await t.createAccount('rlsession')
      const ip = address()
      const first = await t.procedure(SESSION, { label: 'attempt 1', headers: from(ip), body: { identifier: s.handle, password: 'not-the-password' } })
      t.fails(first, 401)
      t.check(first.headers['ratelimit-limit'] === '30', `The first attempt carries RateLimit-Limit ${first.headers['ratelimit-limit']}.`)
      t.check(first.headers['ratelimit-remaining'] === '29', `The first attempt carries RateLimit-Remaining ${first.headers['ratelimit-remaining']}.`)
      for (let i = 2; i <= 30; i++) {
        t.fails(await t.procedure(SESSION, { label: `attempt ${i}`, setup: true, headers: from(ip), body: { identifier: s.handle, password: 'not-the-password' } }), 401)
      }
      const over = t.fails(await t.procedure(SESSION, { label: 'attempt 31', headers: from(ip), body: { identifier: s.handle, password: s.password } }), 429, 'RateLimitExceeded')
      t.check(over.headers['ratelimit-policy'] === '30;w=300', `RateLimit-Policy is ${over.headers['ratelimit-policy']}.`)
      t.check(over.headers['ratelimit-remaining'] === '0', `RateLimit-Remaining is ${over.headers['ratelimit-remaining']}.`)
      t.check(Number(over.headers['retry-after']) > 0, `Retry-After is ${over.headers['retry-after']}.`)
      // The count is for the identifier from that address, so another address signs in.
      t.ok(await t.procedure(SESSION, { label: 'sign in from another address', headers: from(address()), body: { identifier: s.handle, password: s.password } }))
    },
    needs,
  ),

  sad(
    'requestPasswordReset allows 15 an hour from one address',
    async (t) => {
      const ip = address()
      for (let i = 1; i <= 15; i++) {
        const res = await t.procedure('com.atproto.server.requestPasswordReset', { label: `request ${i}`, setup: true, headers: from(ip), body: { email: t.email(`rlreset${i}`) } })
        t.check(res.status !== 429, `Request ${i} was limited.`)
      }
      t.fails(await t.procedure('com.atproto.server.requestPasswordReset', { label: 'request 16', headers: from(ip), body: { email: t.email('rlreset16') } }), 429, 'RateLimitExceeded')
    },
    needs,
  ),

  sad(
    'requestAccountDelete allows 5 an hour for an account, from any address',
    async (t) => {
      const s = await t.createAccount('rldelete')
      const auth = { bearer: s.accessJwt }
      for (let i = 1; i <= 5; i++) {
        t.ok(await t.procedure('com.atproto.server.requestAccountDelete', { label: `request ${i}`, setup: true, auth, headers: from(address()) }))
      }
      t.fails(await t.procedure('com.atproto.server.requestAccountDelete', { label: 'request 6', auth, headers: from(address()) }), 429, 'RateLimitExceeded')
      const other = await t.createAccount('rldelete2')
      t.ok(await t.procedure('com.atproto.server.requestAccountDelete', { label: 'another account', auth: { bearer: other.accessJwt }, headers: from(address()) }))
    },
    needs,
  ),

  sad(
    'repo writes share 5000 points an hour for an account, a create costing 3',
    async (t) => {
      const s = await t.createAccount('rlwrites')
      const auth = { bearer: s.accessJwt }
      const batch = (n: number) => ({
        repo: s.did,
        writes: Array.from({ length: 200 }, (_, i) => ({
          $type: 'com.atproto.repo.applyWrites#create',
          collection: 'com.example.ratelimit',
          rkey: `b${n}-${i}`,
          value: { $type: 'com.example.ratelimit', n, i },
        })),
      })
      // 8 batches of 200 creates use 4800 points.
      for (let n = 1; n <= 8; n++) {
        t.ok(await t.procedure('com.atproto.repo.applyWrites', { label: `batch ${n}`, setup: true, auth, headers: from(address()), body: batch(n) }))
      }
      const over = t.fails(await t.procedure('com.atproto.repo.applyWrites', { label: 'batch 9', auth, headers: from(address()), body: batch(9) }), 429, 'RateLimitExceeded')
      t.check(over.headers['ratelimit-limit'] === '5000', `RateLimit-Limit is ${over.headers['ratelimit-limit']}.`)
      t.fails(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord after the batches', auth, body: { repo: s.did, collection: 'com.example.ratelimit', record: { $type: 'com.example.ratelimit' } } }), 429, 'RateLimitExceeded')
    },
    needs,
  ),

  happy(
    'a call under its limits carries the RateLimit headers',
    async (t) => {
      const res = t.ok(await t.query('com.atproto.server.describeServer', { headers: from(address()) }))
      t.check(res.headers['ratelimit-limit'] === '3000', `RateLimit-Limit is ${res.headers['ratelimit-limit']}.`)
      t.check(res.headers['ratelimit-remaining'] === '2999', `RateLimit-Remaining is ${res.headers['ratelimit-remaining']}.`)
      t.check(res.headers['ratelimit-policy'] === '3000;w=300', `RateLimit-Policy is ${res.headers['ratelimit-policy']}.`)
    },
    needs,
  ),
  happy(
    'a call with the bypass key counts toward no limit',
    async (t) => {
      const key = t.target.rateLimitBypassKey
      if (!key) return t.check(false, `${t.target.name} names no rate limit bypass key.`)
      const s = await t.createAccount('rlbypass')
      const ip = address()
      for (let i = 1; i <= 31; i++) {
        t.fails(await t.procedure(SESSION, { label: `attempt ${i} with the key`, setup: i < 31, headers: { ...from(ip), 'x-ratelimit-bypass': key }, body: { identifier: s.handle, password: 'not-the-password' } }), 401)
      }
      const after = t.fails(await t.procedure(SESSION, { label: 'attempt without the key', headers: from(ip), body: { identifier: s.handle, password: 'not-the-password' } }), 401)
      t.check(after.headers['ratelimit-remaining'] === '29', `The first attempt without the key carries RateLimit-Remaining ${after.headers['ratelimit-remaining']}.`)
    },
    needs,
  ),

  sad(
    'OAuth sign-in allows 25 attempts in 5 minutes for an identifier from one address',
    async (t) => {
      const s = await t.createAccount('rloauth')
      const client = await OAuth.start(t)
      client.headers = from(address())
      for (let i = 1; i <= 25; i++) {
        t.check(!(await oauthSignIn(t, client, s, 'not-the-password')), `Attempt ${i}, with a wrong password, signed in.`)
      }
      t.check(!(await oauthSignIn(t, client, s, s.password)), 'Attempt 26, with the right password, signed in.')
      client.headers = from(address())
      t.check(await oauthSignIn(t, client, s, s.password), 'Signing in from another address did not give a code.')
    },
    oauthNeeds,
  ),

  sad(
    'PAR allows 50 in 5 minutes for a public client from one address',
    async (t) => {
      const client = await OAuth.start(t)
      client.headers = from(address())
      for (let i = 1; i <= 50; i++) {
        t.ok((await client.par(undefined, {}, { label: `PAR ${i}`, setup: true })).res)
      }
      const over = t.fails((await client.par(undefined, {}, { label: 'PAR 51' })).res, 429, 'rate_limit_exceeded')
      t.check(Number(over.headers['retry-after']) > 0, `Retry-After is ${over.headers['retry-after']}.`)
      client.headers = from(address())
      t.ok((await client.par(undefined, {}, { label: 'PAR from another address' })).res)
    },
    oauthNeeds,
  ),
])
