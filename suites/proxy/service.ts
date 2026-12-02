import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const PING = 'com.example.ditto.ping'
const needs = { needs: ['stubs' as const] }

/** The claims of a JWT, without checking its signature. */
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>

/** A stub that answers for the service id ditto_stub, and an account to call it with. */
async function setup(t: Context, name: string) {
  const stub = await t.stub({ ditto_stub: { type: 'DittoStub', endpoint: '{url}' } })
  const s = await t.createAccount(name)
  return { stub, s, proxy: `${stub.did}#ditto_stub` }
}

export default suite('proxy.service', [
  happy(
    'atproto-proxy sends the call to the named service with a service auth token for the method',
    async (t) => {
      const { stub, s, proxy } = await setup(t, 'proxyok')
      await stub.respond(PING, { body: { pong: true } })
      const res = t.ok(await t.query(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': proxy }, query: { n: '1' } }))
      t.check(res.body?.pong === true, 'The answer is not the one the service gave.')
      const [call] = await stub.calls(PING)
      t.check(call, 'The service received no call.')
      t.check(call!.query.n === '1', 'The service did not receive the query parameters.')
      const token = /^Bearer (.+)$/.exec(call!.headers.authorization ?? '')?.[1]
      t.check(token, 'The call to the service carries no service auth token.')
      const c = claims(token!)
      // The service auth spec: iss is the account, aud the service, lxm the method being called.
      t.check(c.iss === s.did, `The token's iss is ${c.iss}.`)
      t.check(c.aud === stub.did || c.aud === proxy, `The token's aud is ${c.aud}.`)
      t.check(c.lxm === PING, `The token's lxm is ${c.lxm}.`)
    },
    needs,
  ),

  happy(
    'a procedure sent through atproto-proxy reaches the service with its body',
    async (t) => {
      const { stub, s, proxy } = await setup(t, 'proxybody')
      t.ok(await t.procedure(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': proxy }, body: { hello: 'world' } }))
      const [call] = await stub.calls(PING)
      t.check(call?.method === 'POST', `The service received ${call?.method ?? 'no call'}.`)
      t.check((call?.body as { hello?: string } | undefined)?.hello === 'world', 'The service did not receive the body.')
    },
    needs,
  ),

  sad(
    'an error from the service reaches the caller with its status and name',
    async (t) => {
      const { stub, s, proxy } = await setup(t, 'proxyerr')
      await stub.respond(PING, { status: 400, body: { error: 'DittoRefused', message: 'The stub refused the call.' } })
      t.fails(await t.query(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': proxy } }), 400, 'DittoRefused')
    },
    needs,
  ),

  sad(
    'atproto-proxy naming a service the DID document lacks is refused',
    async (t) => {
      const { stub, s } = await setup(t, 'proxymissing')
      const res = await t.query(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': `${stub.did}#not_there` } })
      t.check(res.status >= 400 && res.status < 500, `Expected a refusal, got ${res.status}.`)
      t.check((await stub.calls()).length === 0, 'The stub received a call anyway.')
    },
    needs,
  ),

  sad(
    'a malformed atproto-proxy header is refused',
    async (t) => {
      const s = await t.createAccount('proxybad')
      const res = await t.query(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': 'not-a-did' } })
      t.check(res.status >= 400 && res.status < 500, `Expected a refusal, got ${res.status}.`)
    },
  ),
])
