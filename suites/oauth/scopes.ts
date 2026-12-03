// Granular OAuth permissions (the Permission spec): repo:, rpc: and blob: scopes, each signed in for on its own with
// only `atproto` beside it, then held to what it grants. A call outside the grant answers 403.
//
// rpc: permissions are checked through getServiceAuth, which the spec names as one of the two things an rpc:
// permission covers. `aud` is a DID service reference and always required in a scope string, either `aud` or `lxm`
// may be a wildcard but not both, and an invalid permission is ignored. A server that refuses an invalid permission
// at PAR or sign-in ignores it too, so either way it grants nothing.

import { OAuth, REDIRECT_URI, clientId } from '../../src/oauth.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const oauth = { needs: ['oauth' as const] }
const NOTE = 'com.example.ditto.note'
const POST = 'app.bsky.feed.post'
const AUD = 'did:web:service.ditto.test#ditto_svc'
const OTHER_AUD = 'did:web:other.ditto.test#ditto_svc'
const LXM = 'com.example.ditto.ping'
const OTHER_LXM = 'com.example.ditto.pong'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

const note = (body: string) => ({ $type: NOTE, body })

/** Signs a new account in with `atproto` and these permissions. Undefined when the server refuses the request. */
async function granted(t: Context, name: string, permissions: string) {
  const account = await t.createAccount(name)
  const client = await OAuth.start(t)
  const scope = `atproto ${permissions}`
  const id = clientId(scope)
  const { requestUri, verifier } = await client.par(account, { client_id: id, scope }, { setup: true })
  if (!requestUri) return undefined
  const back = await client.authorize(account, requestUri, id)
  if (!back.code) return undefined
  const res = t.ok(await client.token({ client_id: id, grant_type: 'authorization_code', code: back.code, code_verifier: verifier, redirect_uri: REDIRECT_URI }, { setup: true }))
  const token = res.body.access_token as string
  const write = (collection: string, rkey: string, label: string) =>
    client.xrpc('procedure', 'com.atproto.repo.createRecord', token, { label, body: { repo: account.did, collection, rkey, record: collection === POST ? { $type: POST, text: rkey, createdAt: '2026-12-02T00:00:00.000Z' } : note(rkey) } })
  const serviceAuth = (aud: string, lxm: string, label: string) => client.xrpc('query', 'com.atproto.server.getServiceAuth', token, { label, query: { aud, lxm } })
  return { account, client, token, write, serviceAuth }
}

export default suite('oauth.scopes', [
  happy(
    'repo: for one collection writes there and nowhere else',
    async (t) => {
      const g = await granted(t, 'repoone', `repo:${NOTE}`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}.`)
      t.ok(await g.write(NOTE, 'allowed', 'createRecord in the granted collection'))
      t.fails(await g.write(POST, 'refused', 'createRecord in another collection'), 403)
    },
    oauth,
  ),

  happy(
    'repo: with action=create creates but cannot update or delete',
    async (t) => {
      const g = await granted(t, 'repocreate', `repo:${NOTE}?action=create`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}?action=create.`)
      t.ok(await g.write(NOTE, 'made', 'createRecord with create granted'))
      const repo = g.account.did
      t.fails(await g.client.xrpc('procedure', 'com.atproto.repo.putRecord', g.token, { label: 'putRecord over the record', body: { repo, collection: NOTE, rkey: 'made', record: note('changed') } }), 403)
      t.fails(await g.client.xrpc('procedure', 'com.atproto.repo.deleteRecord', g.token, { label: 'deleteRecord of the record', body: { repo, collection: NOTE, rkey: 'made' } }), 403)
    },
    oauth,
  ),

  happy(
    'rpc: for one method and audience grants exactly that pair',
    async (t) => {
      const g = await granted(t, 'rpcpair', `rpc:${LXM}?aud=${AUD}`)
      if (!g) return t.check(false, 'The server refused an rpc: permission with a method and an audience.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for the granted pair'))
      t.fails(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth for another method'), 403)
      t.fails(await g.serviceAuth(OTHER_AUD, LXM, 'getServiceAuth for another audience'), 403)
    },
    oauth,
  ),

  happy(
    'rpc: for one method with aud=* grants it for any audience',
    async (t) => {
      const g = await granted(t, 'rpcanyaud', `rpc:${LXM}?aud=*`)
      if (!g) return t.check(false, 'The server refused rpc: with a method and aud=*.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for one audience'))
      t.ok(await g.serviceAuth(OTHER_AUD, LXM, 'getServiceAuth for another audience'))
      t.fails(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth for another method'), 403)
    },
    oauth,
  ),

  happy(
    'rpc:* for one audience grants any method there and nowhere else',
    async (t) => {
      const g = await granted(t, 'rpcanylxm', `rpc:*?aud=${AUD}`)
      if (!g) return t.check(false, 'The server refused rpc:* with an audience.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for one method'))
      t.ok(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth for another method'))
      t.fails(await g.serviceAuth(OTHER_AUD, LXM, 'getServiceAuth for another audience'), 403)
    },
    oauth,
  ),

  sad(
    'rpc:* with aud=* grants nothing',
    async (t) => {
      // Both wildcards at once is invalid, and an invalid permission is ignored.
      const g = await granted(t, 'rpcbothwild', 'rpc:*?aud=*')
      if (!g) return
      t.fails(await g.serviceAuth(AUD, LXM, 'getServiceAuth under rpc:*?aud=*'), 403)
    },
    oauth,
  ),

  sad(
    'rpc: without an audience grants nothing',
    async (t) => {
      // aud is always required in a scope string, so the permission is invalid and ignored.
      const g = await granted(t, 'rpcnoaud', `rpc:${LXM}`)
      if (!g) return
      t.fails(await g.serviceAuth(AUD, LXM, 'getServiceAuth under rpc: without aud'), 403)
    },
    oauth,
  ),

  happy(
    'blob: for images uploads an image and nothing else',
    async (t) => {
      const g = await granted(t, 'blobimage', 'blob:image/*')
      if (!g) return t.check(false, 'The server refused blob:image/*.')
      t.ok(await g.client.xrpc('procedure', 'com.atproto.repo.uploadBlob', g.token, { label: 'uploadBlob of a PNG', bytes: { data: PNG, type: 'image/png' } }))
      t.fails(await g.client.xrpc('procedure', 'com.atproto.repo.uploadBlob', g.token, { label: 'uploadBlob of plain text', bytes: { data: new TextEncoder().encode('ditto'), type: 'text/plain' } }), 403)
    },
    oauth,
  ),
])
