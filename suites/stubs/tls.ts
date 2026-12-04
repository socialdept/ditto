// Checks that the run's https stand-ins work before scenarios rely on them: the PDS trusts the run's CA, resolves a
// did:web over https, and fetches OAuth client metadata from an https host without a port. They test ditto's network
// as much as the PDS, so a failure here on the reference means the harness is wrong.

import { OAuth } from '../../src/oauth.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const PING = 'com.example.ditto.ping'
const needs = { needs: ['stubs' as const, 'tls' as const] }

/** Client metadata for a public web client whose client_id is on the stub's https URL. */
function publicClient(base: string) {
  return {
    client_id: `${base}/client-metadata.json`,
    client_name: 'ditto https client',
    redirect_uris: [`${base}/cb`],
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    scope: 'atproto',
    application_type: 'web',
    token_endpoint_auth_method: 'none',
    dpop_bound_access_tokens: true,
  }
}

async function par(t: Context, base: string) {
  const client = await OAuth.start(t)
  const account = await t.createAccount('tlsclient')
  return client.par(account, { client_id: `${base}/client-metadata.json`, redirect_uri: `${base}/cb`, scope: 'atproto' })
}

export default suite('stubs.tls', [
  happy(
    'a service on a did:web is reached over https through atproto-proxy',
    async (t) => {
      // Proxying needs the PDS to fetch https://appview.ditto.test/.well-known/did.json and then call the endpoint it
      // names, both over https with the run's CA.
      const appview = await t.service('appview')
      const s = await t.createAccount('tlsproxy')
      // Only this scenario calls PING on the shared AppView, so setting its answer touches no other scenario.
      await appview.respond(PING, { body: { pong: true } })
      const res = t.ok(await t.query(PING, { auth: { bearer: s.accessJwt }, headers: { 'atproto-proxy': `${appview.did}#bsky_appview` }, query: { n: '1' } }))
      t.check(res.body?.pong === true, 'The answer is not the one the AppView gave.')
      const [call] = await appview.calls(PING, { iss: s.did })
      t.check(call, 'The AppView received no call from this account.')
      t.check(call?.query.n === '1', 'The AppView did not receive the query parameters.')
    },
    needs,
  ),

  happy(
    'OAuth client metadata is fetched from an https host without a port',
    async (t) => {
      const stub = await t.stub()
      t.check(stub.httpsUrl, 'The stubs give no https URL.')
      await stub.serve({ 'client-metadata.json': publicClient(stub.httpsUrl!) })
      const { res, requestUri } = await par(t, stub.httpsUrl!)
      t.ok(res)
      t.check(requestUri, 'PAR gave no request_uri.')
    },
    needs,
  ),

  sad(
    'a client_id on an https host that serves no metadata is refused',
    async (t) => {
      // The counterpart of the scenario above: a PAR succeeds only because the metadata was fetched.
      const stub = await t.stub()
      const { res } = await par(t, stub.httpsUrl!)
      t.fails(res, 400)
    },
    needs,
  ),
])
