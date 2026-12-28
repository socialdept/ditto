// Signing in with a chosen set of OAuth scopes, for the scope suites. The session's calls go out with its DPoP-bound
// access token.

import { OAuth, REDIRECT_URI, clientId, type Tokens } from './oauth.ts'
import type { Context } from './scenario.ts'

export const NOTE = 'com.example.ditto.note'
export const POST = 'app.bsky.feed.post'

type CallOptions = { body?: unknown; query?: Record<string, string>; bytes?: { data: Uint8Array; type: string } }

/** Signs a new account in with exactly these scopes. Undefined when the server refuses the request. */
export async function granted(t: Context, name: string, scope: string) {
  const account = await t.createAccount(name)
  const client = await OAuth.start(t)
  const id = clientId(scope)
  const { requestUri, verifier } = await client.par(account, { client_id: id, scope }, { setup: true })
  if (!requestUri) return undefined
  const back = await client.authorize(account, requestUri, id)
  if (!back.code) return undefined
  const res = t.ok(await client.token({ client_id: id, grant_type: 'authorization_code', code: back.code, code_verifier: verifier, redirect_uri: REDIRECT_URI }, { setup: true }))
  const token = res.body.access_token as string
  const call = (kind: 'query' | 'procedure', nsid: string, label: string, opts: CallOptions = {}) =>
    client.xrpc(kind, nsid, token, { label, ...opts })
  const write = (collection: string, rkey: string, label: string) =>
    call('procedure', 'com.atproto.repo.createRecord', label, {
      body: { repo: account.did, collection, rkey: collection === POST ? undefined : rkey, record: collection === POST ? { $type: POST, text: rkey, createdAt: '2026-12-02T00:00:00.000Z' } : { $type: NOTE, body: rkey } },
    })
  const serviceAuth = (aud: string, lxm: string, label: string) => call('query', 'com.atproto.server.getServiceAuth', label, { query: { aud, lxm } })
  return { account, client, call, write, serviceAuth, id, tokens: res.body as Tokens }
}

