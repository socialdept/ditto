import { happy, sad, suite } from '../../src/scenario.ts'
import { verifyServiceJwt } from '../../src/verify.ts'

const plc = { needs: ['plc' as const] }
const AUD = 'did:web:service.ditto.test'
const LXM = 'com.atproto.repo.listRecords'

export default suite('server.identity', [
  happy(
    'getServiceAuth issues a token signed by the account key',
    async (t) => {
      const s = await t.createAccount('svcauth')
      const res = t.ok(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM } }))
      const jwt = await verifyServiceJwt(res.body.token, await t.signingKey(s.did))
      if (!jwt.ok) return t.check(false, `The token does not verify: ${jwt.error}`)
      const p = jwt.payload
      t.check(p.iss === s.did && p.aud === AUD && p.lxm === LXM, `The token says iss ${p.iss}, aud ${p.aud}, lxm ${p.lxm}.`)
      const ttl = p.exp - Math.floor(Date.now() / 1000)
      t.check(ttl > 0 && ttl <= 3600, `The token expires in ${ttl} s.`)
    },
    plc,
  ),

  happy('getServiceAuth honours a requested expiry', async (t) => {
    const s = await t.createAccount('svcexp')
    const exp = Math.floor(Date.now() / 1000) + 120
    const res = t.ok(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }))
    const payload = JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64url').toString())
    t.check(payload.exp === exp, `The token expires at ${payload.exp}, ${exp} was asked for.`)
  }),

  sad('getServiceAuth refuses an expiry more than an hour out', async (t) => {
    const s = await t.createAccount('svclong')
    const exp = Math.floor(Date.now() / 1000) + 7200
    t.fails(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }), 400, 'BadExpiration')
  }),

  sad('getServiceAuth refuses an expiry in the past', async (t) => {
    const s = await t.createAccount('svcpast')
    const exp = Math.floor(Date.now() / 1000) - 60
    t.fails(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }), 400, 'BadExpiration')
  }),

  sad('getServiceAuth refuses a call without auth', async (t) => {
    t.fails(await t.query('com.atproto.server.getServiceAuth', { query: { aud: AUD, lxm: LXM } }), 401)
  }),

  happy('resolveHandle resolves a local handle', async (t) => {
    const s = await t.createAccount('resolve')
    const res = t.ok(await t.query('com.atproto.identity.resolveHandle', { query: { handle: s.handle } }))
    t.check(res.body.did === s.did, `resolveHandle returned ${res.body.did}.`)
  }),

  sad('resolveHandle of an unknown handle fails', async (t) => {
    const res = await t.query('com.atproto.identity.resolveHandle', { query: { handle: t.handle('nobody') } })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('resolveHandle refuses a malformed handle', async (t) => {
    t.fails(await t.query('com.atproto.identity.resolveHandle', { query: { handle: 'not a handle' } }), 400)
  }),

  happy('updateHandle moves the account to a new handle', async (t) => {
    const s = await t.createAccount('moving')
    const handle = t.handle('moved')
    t.ok(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: s.accessJwt }, body: { handle } }))
    const res = t.ok(await t.query('com.atproto.identity.resolveHandle', { label: 'resolveHandle of the new handle', query: { handle } }))
    t.check(res.body.did === s.did, `The new handle resolves to ${res.body.did}.`)
    const old = await t.query('com.atproto.identity.resolveHandle', { label: 'resolveHandle of the old handle', query: { handle: s.handle } })
    t.check(old.status >= 400, `The old handle still resolves (${old.status}).`)
  }),

  sad('updateHandle refuses a handle another account holds', async (t) => {
    const a = await t.createAccount('owner')
    const b = await t.createAccount('taker')
    t.fails(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: b.accessJwt }, body: { handle: a.handle } }), 400)
  }),

  sad('updateHandle refuses a malformed handle', async (t) => {
    const s = await t.createAccount('badhandle')
    t.fails(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: s.accessJwt }, body: { handle: 'not a handle' } }), 400)
  }),
])
