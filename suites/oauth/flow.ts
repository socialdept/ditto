// OAuth as an atproto app signs in: a loopback client, PAR, PKCE, DPoP-bound tokens. The outline follows PDS MOOver's
// OAuth flow tests (tangled.org/@pds.dad/pds-moover), against real servers here.

import { DpopKey, OAuth, REDIRECT_URI, clientId } from '../../src/oauth.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const oauth = { needs: ['oauth' as const] }
// Servers may sign with more algorithms than the ES256 atproto requires, and advertise more prompts or endpoints.
const OPTIONAL = ['request_object_signing_alg_values_supported', 'token_endpoint_auth_signing_alg_values_supported', 'dpop_signing_alg_values_supported', 'prompt_values_supported', 'introspection_endpoint']

/** An account and an OAuth client signed in as it. */
async function signedIn(t: Context, name: string) {
  const account = await t.createAccount(name, {})
  const client = await OAuth.start(t)
  const { tokens, back } = await client.signIn(account)
  return { account, client, tokens, back }
}

export default suite('oauth.flow', [
  happy('metadata names the PDS as its own authorization server', async (t) => {
    const resource = t.ok(await t.http('GET', '/.well-known/oauth-protected-resource'))
    const server = t.ok(await t.http('GET', '/.well-known/oauth-authorization-server', { ignore: OPTIONAL }))
    const as = server.body ?? {}
    t.check(resource.body?.authorization_servers?.includes(as.issuer), `The resource names ${resource.body?.authorization_servers} as its authorization servers, not ${as.issuer}.`)
    t.check(as.require_pushed_authorization_requests === true, 'PAR is not required.')
    t.check(as.client_id_metadata_document_supported === true, 'Client metadata documents are not supported.')
    t.check(as.dpop_signing_alg_values_supported?.includes('ES256'), 'DPoP with ES256 is not supported.')
    t.check(as.code_challenge_methods_supported?.includes('S256'), 'PKCE with S256 is not supported.')
    // OAuth spec: token_endpoint_auth_methods_supported must include none (public clients) and private_key_jwt.
    for (const method of ['none', 'private_key_jwt']) {
      t.check(as.token_endpoint_auth_methods_supported?.includes(method), `Client authentication with ${method} is not advertised.`)
    }
  }),

  happy(
    'signing in gives DPoP tokens that authenticate XRPC calls',
    async (t) => {
      const { account, client, tokens, back } = await signedIn(t, 'oauth')
      t.check(back.state === 'ditto-state', `The callback carries state ${back.state}.`)
      t.check(back.iss === client.issuer, `The callback names the issuer ${back.iss}.`)
      t.check(tokens.token_type === 'DPoP', `The token type is ${tokens.token_type}.`)
      t.check(tokens.sub === account.did, `The token is for ${tokens.sub}.`)
      t.check(tokens.scope?.split(' ').includes('atproto'), `The granted scope is ${tokens.scope}.`)
      const session = t.ok(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token))
      t.check(session.body?.did === account.did, `getSession answers for ${session.body?.did}.`)
      t.ok(await client.xrpc('procedure', 'com.atproto.repo.createRecord', tokens.access_token, { body: { repo: account.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: 'signed in through OAuth', createdAt: new Date().toISOString() } } }))
    },
    { ...oauth, id: 'sign-in-gives-dpop-tokens' },
  ),

  sad(
    'token refuses a wrong PKCE verifier',
    async (t) => {
      const account = await t.createAccount('pkce')
      const client = await OAuth.start(t)
      const { requestUri } = await client.par(account, {}, { setup: true })
      const back = await client.authorize(account, requestUri!)
      t.fails(await client.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: 'x'.repeat(43), redirect_uri: REDIRECT_URI }), 400, 'invalid_grant')
    },
    oauth,
  ),

  sad(
    'an authorization code works once',
    async (t) => {
      const account = await t.createAccount('codeonce')
      const client = await OAuth.start(t)
      const { requestUri, verifier } = await client.par(account, {}, { setup: true })
      const back = await client.authorize(account, requestUri!)
      const grant = { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI }
      t.ok(await client.token(grant, { label: 'token with the code' }))
      t.fails(await client.token(grant, { label: 'token with the same code again' }), 400, 'invalid_grant')
    },
    oauth,
  ),

  happy(
    'refresh rotates the tokens, and a used refresh token is refused',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'refresh')
      const next = t.ok(await client.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token! }, { label: 'refresh' }))
      t.check(next.body?.access_token && next.body.access_token !== tokens.access_token, 'Refreshing kept the same access token.')
      t.check(next.body?.refresh_token && next.body.refresh_token !== tokens.refresh_token, 'Refreshing kept the same refresh token.')
      t.ok(await client.xrpc('query', 'com.atproto.server.getSession', next.body.access_token, { label: 'getSession with the new token' }))
      t.fails(await client.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token! }, { label: 'refresh with the used token' }), 400, 'invalid_grant')
    },
    oauth,
  ),

  happy(
    'an access token lives less than 30 minutes',
    async (t) => {
      // The OAuth spec: "access token lifetimes should be less than 30 minutes in all situations."
      const { tokens } = await signedIn(t, 'lifetime')
      const seconds = tokens.expires_in
      t.check(typeof seconds === 'number' && seconds > 0, `The token response gives expires_in ${seconds}.`)
      t.check(typeof seconds === 'number' && seconds < 1800, `The access token lives ${seconds} seconds, 30 minutes or more.`)
    },
    oauth,
  ),

  happy(
    'revoking the refresh token ends the session',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'revoke')
      // RFC 7009 gives the answer no body, so only its status counts.
      t.ok(await client.post('/oauth/revoke', { token: tokens.refresh_token!, client_id: clientId() }, { label: 'revoke', setup: true }))
      t.fails(await client.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token! }, { label: 'refresh after revoke' }), 400, 'invalid_grant')
      t.fails(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token, { label: 'getSession after revoke' }), 401)
    },
    oauth,
  ),

  sad(
    'a refused consent comes back as access_denied',
    async (t) => {
      const account = await t.createAccount('deny')
      const client = await OAuth.start(t)
      const { requestUri } = await client.par(account, {}, { setup: true })
      const back = await client.authorize(account, requestUri!, clientId(), 'reject')
      t.check(back.error === 'access_denied', `The callback carries error ${back.error}.`)
      t.check(!back.code, 'The callback carries a code.')
    },
    oauth,
  ),

  happy(
    'a session with only the atproto scope cannot write or read the email',
    async (t) => {
      const account = await t.createAccount('narrow')
      const client = await OAuth.start(t)
      const { requestUri, verifier } = await client.par(account, { scope: 'atproto' }, { setup: true })
      const back = await client.authorize(account, requestUri!)
      const res = t.ok(await client.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI }))
      t.check(res.body?.scope === 'atproto', `The granted scope is ${res.body?.scope}.`)
      const session = t.ok(await client.xrpc('query', 'com.atproto.server.getSession', res.body.access_token, { ignore: ['email', 'emailConfirmed', 'emailAuthFactor'] }))
      t.check(session.body?.email === undefined, 'getSession shows the email without transition:email.')
      t.fails(await client.xrpc('procedure', 'com.atproto.repo.createRecord', res.body.access_token, { body: { repo: account.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: 'not allowed', createdAt: new Date().toISOString() } } }), 403)
    },
    oauth,
  ),

  sad('PAR without a nonce asks for one', async (t) => {
    const client = await OAuth.start(t)
    const { res: first } = await client.par(undefined, {}, { label: 'PAR without a nonce' }, { nonce: false })
    t.fails(first, 400, 'use_dpop_nonce')
    t.check(!!first.headers['dpop-nonce'], 'The refusal gives no DPoP-Nonce header.')
  }),

  sad('PAR refuses a redirect_uri the client does not list', async (t) => {
    const client = await OAuth.start(t)
    t.fails((await client.par(undefined, { redirect_uri: 'http://127.0.0.1/elsewhere' })).res, 400)
  }),

  sad('PAR refuses a request without PKCE', async (t) => {
    const client = await OAuth.start(t)
    t.fails((await client.par(undefined, { code_challenge: undefined, code_challenge_method: undefined })).res, 400)
  }),

  sad('PAR refuses the plain PKCE method', async (t) => {
    const client = await OAuth.start(t)
    t.fails((await client.par(undefined, { code_challenge: 'plain-challenge-'.padEnd(43, 'x'), code_challenge_method: 'plain' })).res, 400)
  }),

  sad(
    'token refuses a DPoP proof from another key',
    async (t) => {
      const account = await t.createAccount('otherkey')
      const client = await OAuth.start(t)
      const { requestUri, verifier } = await client.par(account, {}, { setup: true })
      const back = await client.authorize(account, requestUri!)
      const other = await DpopKey.create()
      t.fails(await client.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI }, {}, { key: other }), 400)
    },
    { ...oauth, id: 'token-refuses-another-dpop-key' },
  ),

  sad(
    'a DPoP access token is refused as a bearer token',
    async (t) => {
      const { tokens } = await signedIn(t, 'bearer')
      const res = await t.query('com.atproto.server.getSession', { auth: { bearer: tokens.access_token } })
      t.check(res.status >= 400 && res.status < 500, `getSession answered ${res.status}.`)
    },
    { ...oauth, id: 'dpop-token-refused-as-bearer' },
  ),

  sad(
    'a DPoP proof works once',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'replay')
      t.ok(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token, { label: 'getSession' }))
      t.fails(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token, { label: 'getSession with the same proof' }, { proof: client.lastProof }), 401)
    },
    { ...oauth, id: 'dpop-proof-works-once' },
  ),

  sad(
    'a DPoP access token is refused with a proof from another key',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'stolen')
      t.fails(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token, {}, { key: await DpopKey.create() }), 401)
    },
    { ...oauth, id: 'dpop-token-refused-with-another-key' },
  ),

  sad(
    'authorize with prompt=none and no session gives no code',
    async (t) => {
      // Without a signed-in user nothing can approve the request. A server may show its sign-in page or send the
      // browser back with an error, and either way it must not issue a code.
      const account = await t.createAccount('promptnone')
      const client = await OAuth.start(t)
      const { requestUri, clientId: id } = await client.par(account, { prompt: 'none' }, { setup: true })
      if (!requestUri) return
      const res = await t.http('GET', `/oauth/authorize?${new URLSearchParams({ client_id: id, request_uri: requestUri })}`, { label: 'authorize with prompt=none', ignore: ['body'] })
      const location = res.headers.location ? new URL(res.headers.location, client.issuer) : undefined
      t.check(!location?.searchParams.has('code'), `authorize sent the browser back with a code: ${location?.href}.`)
    },
    oauth,
  ),
])
