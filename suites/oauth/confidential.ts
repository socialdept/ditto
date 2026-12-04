// Confidential OAuth clients: a web client whose metadata is served from an https host, authenticating to the
// authorization server with private_key_jwt. From the OAuth spec's "Confidential Client Authentication" and "Tokens and
// Session Lifetime", which allows confidential clients longer sessions than public ones, with individual refresh
// tokens limited to 180 days.

import { ConfidentialClient, OAuth, challenge, random } from '../../src/oauth.ts'
import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'oauth' as const] }
const timed = { needs: ['stubs' as const, 'tls' as const, 'oauth' as const, 'clock' as const] }
const HOUR = 60 * 60
const DAY = 24 * HOUR

/** A confidential client with its metadata served, an account, and an OAuth session ready to push a request. */
async function setup(t: Context, name: string) {
  const stub = await t.stub()
  const client = await ConfidentialClient.create(stub.httpsUrl!)
  await stub.serve({ 'client-metadata.json': client.metadata() })
  const account = await t.createAccount(name)
  const oauth = await OAuth.start(t)
  return { stub, client, account, oauth }
}

async function par(t: Context, oauth: OAuth, client: ConfidentialClient, account: Session, auth: Record<string, string>, label = 'PAR') {
  const verifier = random()
  const res = await oauth.post('/oauth/par', { client_id: client.clientId, response_type: 'code', redirect_uri: client.redirectUri, scope: 'atproto transition:generic', state: 'ditto-state', code_challenge: challenge(verifier), code_challenge_method: 'S256', login_hint: account.handle, ...auth }, { label })
  return { res, verifier, requestUri: res.body?.request_uri as string | undefined }
}

/** The whole sign-in as a confidential client, returning its tokens. */
async function signIn(t: Context, oauth: OAuth, client: ConfidentialClient, account: Session) {
  const { verifier, requestUri } = await par(t, oauth, client, account, await client.assertion(oauth.issuer, t.now()))
  t.check(requestUri, 'PAR gave no request_uri.')
  const back = await oauth.authorize(account, requestUri!, client.clientId)
  t.check(back.code, `Signing in came back without a code${back.error ? `: ${back.error}` : ''}.`)
  const res = t.ok(await oauth.post('/oauth/token', { client_id: client.clientId, grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: client.redirectUri, ...(await client.assertion(oauth.issuer, t.now())) }, { label: 'token' }))
  return res.body as { access_token: string; refresh_token: string }
}

const refresh = async (t: Context, oauth: OAuth, client: ConfidentialClient, token: string, label: string, auth?: Record<string, string>) =>
  oauth.post('/oauth/token', { client_id: client.clientId, grant_type: 'refresh_token', refresh_token: token, ...(auth ?? (await client.assertion(oauth.issuer, t.now()))) }, { label })

export default suite('oauth.confidential', [
  happy(
    'a confidential client signs in with private_key_jwt and refreshes',
    async (t) => {
      const { client, account, oauth } = await setup(t, 'confsign')
      const tokens = await signIn(t, oauth, client, account)
      const session = t.ok(await oauth.xrpc('query', 'com.atproto.server.getSession', tokens.access_token))
      t.check(session.body?.did === account.did, 'The access token is not for the account that signed in.')
      const next = t.ok(await refresh(t, oauth, client, tokens.refresh_token, 'refresh'))
      t.check(next.body?.refresh_token, 'Refreshing gave no new refresh token.')
    },
    needs,
  ),

  sad(
    'an assertion signed with a key the metadata does not publish is refused',
    async (t) => {
      const { client, account, oauth } = await setup(t, 'confkey')
      const other = await ConfidentialClient.create(client.base)
      const { res } = await par(t, oauth, client, account, await client.assertion(oauth.issuer, t.now(), { with: other }))
      t.fails(res, 400, 'invalid_client')
    },
    needs,
  ),

  sad(
    'a client whose metadata asks for private_key_jwt is refused without an assertion',
    async (t) => {
      const { client, account, oauth } = await setup(t, 'confnone')
      // RFC 6749 section 5.2: invalid_client is for a failed client authentication, "no client authentication
      // included" among them.
      const { res } = await par(t, oauth, client, account, {})
      t.fails(res, 400, 'invalid_client')
    },
    needs,
  ),

  sad(
    'a client assertion is refused the second time it is used',
    async (t) => {
      const { client, account, oauth } = await setup(t, 'confreplay')
      // RFC 7523 section 3.2: a client JWT that is not valid, a replayed one included, answers invalid_client.
      const auth = await client.assertion(oauth.issuer, t.now())
      t.ok((await par(t, oauth, client, account, auth, 'PAR with a new assertion')).res)
      t.fails((await par(t, oauth, client, account, auth, 'PAR with the same assertion')).res, 400, 'invalid_client')
    },
    needs,
  ),

  sad(
    "a confidential client's refresh token is refused without the client's assertion",
    async (t) => {
      const { client, account, oauth } = await setup(t, 'confrefresh')
      const tokens = await signIn(t, oauth, client, account)
      t.fails(await refresh(t, oauth, client, tokens.refresh_token, 'refresh without an assertion', {}), 400)
    },
    needs,
  ),

  happy(
    "a confidential client's refresh token still works after 2 weeks",
    async (t) => {
      const { client, account, oauth } = await setup(t, 'conf2w')
      const tokens = await signIn(t, oauth, client, account)
      await t.advanceClock(14 * DAY + HOUR)
      t.ok(await refresh(t, oauth, client, tokens.refresh_token, 'refresh 2 weeks and an hour later'))
    },
    timed,
  ),

  sad(
    "a confidential client's refresh token is refused after 180 days",
    async (t) => {
      const { client, account, oauth } = await setup(t, 'conf180')
      const tokens = await signIn(t, oauth, client, account)
      await t.advanceClock(180 * DAY + HOUR)
      t.fails(await refresh(t, oauth, client, tokens.refresh_token, 'refresh 180 days and an hour later'), 400, 'invalid_grant')
    },
    timed,
  ),
])
