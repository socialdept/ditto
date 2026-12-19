// Granular OAuth permissions (the Permission spec): repo:, rpc:, blob:, account: and identity: scopes, each signed in
// for on its own with only `atproto` beside it, then held to what it grants. A call outside the grant answers 403.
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
const TEXT = { data: new TextEncoder().encode('ditto'), type: 'text/plain' }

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
    client.xrpc('procedure', 'com.atproto.repo.createRecord', token, { label, body: { repo: account.did, collection, rkey: collection === POST ? undefined : rkey, record: collection === POST ? { $type: POST, text: rkey, createdAt: '2026-12-02T00:00:00.000Z' } : note(rkey) } })
  const serviceAuth = (aud: string, lxm: string, label: string) => client.xrpc('query', 'com.atproto.server.getServiceAuth', token, { label, query: { aud, lxm } })
  const call = (kind: 'query' | 'procedure', nsid: string, label: string, opts: { body?: unknown; query?: Record<string, string>; bytes?: { data: Uint8Array; type: string } } = {}) =>
    client.xrpc(kind, nsid, token, { label, ...opts })
  return { account, client, token, write, serviceAuth, call }
}

/** A note in the account's repo, written with its password session, for a grant that cannot create one. */
async function seed(t: Context, account: { did: string; accessJwt: string }, rkey: string) {
  t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord with the password session', setup: true, auth: { bearer: account.accessJwt }, body: { repo: account.did, collection: NOTE, rkey, record: note(rkey) } }))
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
  happy(
    'repo:* writes to any collection',
    async (t) => {
      const g = await granted(t, 'repoall', 'repo:*')
      if (!g) return t.check(false, 'The server refused repo:*.')
      t.ok(await g.write(NOTE, 'note', 'createRecord of a note'))
      t.ok(await g.write(POST, 'post', 'createRecord of a post'))
    },
    oauth,
  ),

  happy(
    'repo: with action=update updates through applyWrites only',
    async (t) => {
      // putRecord may create or update, so it needs both actions whether or not the record exists.
      const g = await granted(t, 'repoupdate', `repo:${NOTE}?action=update`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}?action=update.`)
      await seed(t, g.account, 'there')
      const repo = g.account.did
      t.ok(await g.call('procedure', 'com.atproto.repo.applyWrites', 'applyWrites update of the record', { body: { repo, writes: [{ $type: 'com.atproto.repo.applyWrites#update', collection: NOTE, rkey: 'there', value: note('changed') }] } }))
      t.fails(await g.call('procedure', 'com.atproto.repo.putRecord', 'putRecord over the record with update granted', { body: { repo, collection: NOTE, rkey: 'there', record: note('again') } }), 403)
      t.fails(await g.write(NOTE, 'new', 'createRecord with update granted'), 403)
      t.fails(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord with update granted', { body: { repo, collection: NOTE, rkey: 'there' } }), 403)
    },
    oauth,
  ),

  happy(
    'repo: with create and update in one permission uses putRecord',
    async (t) => {
      const g = await granted(t, 'repoput', `repo:${NOTE}?action=create&action=update`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}?action=create&action=update.`)
      const repo = g.account.did
      t.ok(await g.call('procedure', 'com.atproto.repo.putRecord', 'putRecord of a new record', { body: { repo, collection: NOTE, rkey: 'made', record: note('made') } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.putRecord', 'putRecord over the record', { body: { repo, collection: NOTE, rkey: 'made', record: note('changed') } }))
      t.fails(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord with create and update granted', { body: { repo, collection: NOTE, rkey: 'made' } }), 403)
    },
    oauth,
  ),

  happy(
    'repo: with action=delete deletes but cannot create',
    async (t) => {
      const g = await granted(t, 'repodelete', `repo:${NOTE}?action=delete`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}?action=delete.`)
      await seed(t, g.account, 'there')
      t.fails(await g.write(NOTE, 'new', 'createRecord with delete granted'), 403)
      t.ok(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord of the record', { body: { repo: g.account.did, collection: NOTE, rkey: 'there' } }))
    },
    oauth,
  ),

  happy(
    'repo: with two collections as parameters writes to both',
    async (t) => {
      const g = await granted(t, 'repotwo', `repo?collection=${NOTE}&collection=${POST}`)
      if (!g) return t.check(false, 'The server refused repo: with two collection parameters.')
      t.ok(await g.write(NOTE, 'note', 'createRecord of a note'))
      t.ok(await g.write(POST, 'post', 'createRecord of a post'))
      t.fails(await g.write('com.example.ditto.other', 'other', 'createRecord in a third collection'), 403)
    },
    oauth,
  ),

  sad(
    'applyWrites with one write outside the grant is refused whole',
    async (t) => {
      const g = await granted(t, 'repobatch', `repo:${NOTE}`)
      if (!g) return t.check(false, `The server refused repo:${NOTE}.`)
      const repo = g.account.did
      t.fails(
        await g.call('procedure', 'com.atproto.repo.applyWrites', 'applyWrites of a note and a post', {
          body: {
            repo,
            writes: [
              { $type: 'com.atproto.repo.applyWrites#create', collection: NOTE, rkey: 'inside', value: note('inside') },
              { $type: 'com.atproto.repo.applyWrites#create', collection: POST, rkey: 'outside', value: { $type: POST, text: 'outside', createdAt: '2026-12-02T00:00:00.000Z' } },
            ],
          },
        }),
        403,
      )
      t.fails(await t.query('com.atproto.repo.getRecord', { label: 'getRecord of the granted write', query: { repo, collection: NOTE, rkey: 'inside' } }), 400)
    },
    oauth,
  ),

  happy(
    'blob:*/* uploads any type',
    async (t) => {
      const g = await granted(t, 'bloball', 'blob:*/*')
      if (!g) return t.check(false, 'The server refused blob:*/*.')
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob of a PNG', { bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob of plain text', { bytes: TEXT }))
    },
    oauth,
  ),

  happy(
    'blob: for one type uploads only that type',
    async (t) => {
      const g = await granted(t, 'blobpng', 'blob:image/png')
      if (!g) return t.check(false, 'The server refused blob:image/png.')
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as image/png', { bytes: { data: PNG, type: 'image/png' } }))
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as image/jpeg', { bytes: { data: PNG, type: 'image/jpeg' } }), 403)
    },
    oauth,
  ),

  happy(
    'account:email shows the email in the session and cannot change it',
    async (t) => {
      const g = await granted(t, 'emailread', 'account:email')
      if (!g) return t.check(false, 'The server refused account:email.')
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === g.account.email, 'getSession left out the email under account:email.')
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation with read granted'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.confirmEmail', 'confirmEmail with read granted', { body: { email: g.account.email, token: 'AAAAA-AAAAA' } }), 403)
    },
    oauth,
  ),

  happy(
    'account:email with action=manage asks for a confirmation email',
    async (t) => {
      const g = await granted(t, 'emailmanage', 'account:email?action=manage')
      if (!g) return t.check(false, 'The server refused account:email?action=manage.')
      t.ok(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation'))
      // The spec leaves changing the address to the account's own pages, so an app is refused even with manage.
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailUpdate', 'requestEmailUpdate'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.updateEmail', 'updateEmail', { body: { email: t.email('emailmanagenew') } }), 403)
    },
    oauth,
  ),

  happy(
    'account:repo with action=manage may import a repo',
    async (t) => {
      const read = await granted(t, 'reporead', 'account:repo')
      if (!read) return t.check(false, 'The server refused account:repo.')
      t.fails(await read.call('procedure', 'com.atproto.repo.importRepo', 'importRepo with read granted', { bytes: { data: new Uint8Array(), type: 'application/vnd.ipld.car' } }), 403)
      const manage = await granted(t, 'repomanage', 'account:repo?action=manage')
      if (!manage) return t.check(false, 'The server refused account:repo?action=manage.')
      // An empty CAR is refused as input, which shows the permission was enough to reach it.
      const res = await manage.call('procedure', 'com.atproto.repo.importRepo', 'importRepo of an empty CAR with manage granted', { bytes: { data: new Uint8Array(), type: 'application/vnd.ipld.car' } })
      t.check(res.status !== 403 && res.status !== 401, `importRepo with manage granted was refused: ${res.status} ${res.error ?? ''}`)
    },
    oauth,
  ),

  happy(
    'account:status with action=manage deactivates the account',
    async (t) => {
      const g = await granted(t, 'statusmanage', 'account:status?action=manage')
      if (!g) return t.check(false, 'The server refused account:status?action=manage.')
      // No OAuth session may activate an account, whatever it was granted.
      t.fails(await g.call('procedure', 'com.atproto.server.activateAccount', 'activateAccount'), 403)
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
      const status = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus with the password session', auth: { bearer: g.account.accessJwt } }))
      t.check(status.body?.activated === false, 'The account is still active after deactivateAccount.')
    },
    oauth,
  ),

  sad(
    'deactivating through OAuth ends the session that did it',
    async (t) => {
      // The reference deletes the account's sessions when an OAuth session deactivates it, so the token stops working.
      const g = await granted(t, 'statusends', 'account:status?action=manage')
      if (!g) return t.check(false, 'The server refused account:status?action=manage.')
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
      t.fails(await g.call('query', 'com.atproto.server.getSession', 'getSession with the same session'), 401)
    },
    oauth,
  ),

  happy(
    'account:status given as parameters deactivates the account',
    async (t) => {
      const g = await granted(t, 'statusparams', 'account?attr=status&action=manage')
      if (!g) return t.check(false, 'The server refused account?attr=status&action=manage.')
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
    },
    oauth,
  ),

  sad(
    'account:status without manage cannot deactivate',
    async (t) => {
      const g = await granted(t, 'statusread', 'account:status')
      if (!g) return t.check(false, 'The server refused account:status.')
      t.fails(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount with read granted', { body: {} }), 403)
    },
    oauth,
  ),

  sad(
    'account: with an unknown attribute grants nothing',
    async (t) => {
      // An invalid permission is ignored, or the whole request is refused.
      const g = await granted(t, 'accountbogus', 'account:bogus?action=manage')
      if (!g) return
      t.fails(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount under account:bogus', { body: {} }), 403)
    },
    oauth,
  ),

  happy(
    'identity:handle changes the handle and nothing else in the identity',
    async (t) => {
      const g = await granted(t, 'identhandle', 'identity:handle')
      if (!g) return t.check(false, 'The server refused identity:handle.')
      t.ok(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('identhandlenew') } }))
      t.fails(await g.call('procedure', 'com.atproto.identity.requestPlcOperationSignature', 'requestPlcOperationSignature with handle granted'), 403)
      t.fails(await g.call('procedure', 'com.atproto.identity.signPlcOperation', 'signPlcOperation with handle granted', { body: { token: 'AAAAA-AAAAA' } }), 403)
      t.fails(await g.call('procedure', 'com.atproto.identity.submitPlcOperation', 'submitPlcOperation with handle granted', { body: { operation: {} } }), 403)
    },
    oauth,
  ),

  happy(
    'identity:* changes the handle and asks to sign an identity change',
    async (t) => {
      const g = await granted(t, 'identall', 'identity:*')
      if (!g) return t.check(false, 'The server refused identity:*.')
      t.ok(await g.call('procedure', 'com.atproto.identity.requestPlcOperationSignature', 'requestPlcOperationSignature'))
      t.ok(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('identallnew') } }))
    },
    oauth,
  ),
  sad(
    'repo: permissions the spec does not allow grant nothing',
    async (t) => {
      // action=*, a collection given both positionally and as a parameter, and a parameter repo: does not have. Each is
      // invalid, so it is ignored, or the whole request is refused.
      for (const [name, scope] of [['repostar', `repo:${NOTE}?action=*`], ['repoboth', `repo:${NOTE}?collection=${POST}`], ['repoparam', `repo:${NOTE}?mode=all`]]) {
        const g = await granted(t, name!, scope!)
        if (g) t.fails(await g.write(NOTE, 'refused', `createRecord under ${scope}`), 403)
      }
    },
    oauth,
  ),

  happy(
    'rpc: with two methods as parameters grants both',
    async (t) => {
      const g = await granted(t, 'rpctwo', `rpc?lxm=${LXM}&lxm=${OTHER_LXM}&aud=${AUD}`)
      if (!g) return t.check(false, 'The server refused rpc: with two lxm parameters.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for the first method'))
      t.ok(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth for the second method'))
      t.fails(await g.serviceAuth(AUD, 'com.example.ditto.third', 'getServiceAuth for a third method'), 403)
    },
    oauth,
  ),

  happy(
    'blob: with two types as parameters accepts both',
    async (t) => {
      const g = await granted(t, 'blobtwo', 'blob?accept=image/png&accept=text/plain')
      if (!g) return t.check(false, 'The server refused blob: with two accept parameters.')
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as image/png', { bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as text/plain', { bytes: TEXT }))
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as image/jpeg', { bytes: { data: PNG, type: 'image/jpeg' } }), 403)
    },
    oauth,
  ),

  sad(
    'blob: without a subtype grants nothing',
    async (t) => {
      const g = await granted(t, 'blobbare', 'blob:image')
      if (!g) return
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob under blob:image', { bytes: { data: PNG, type: 'image/png' } }), 403)
    },
    oauth,
  ),

  happy(
    'account:status with read and manage in one permission deactivates the account',
    async (t) => {
      const g = await granted(t, 'statusboth', 'account:status?action=read&action=manage')
      if (!g) return t.check(false, 'The server refused account:status?action=read&action=manage.')
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
    },
    oauth,
  ),

  sad(
    'identity: with an unknown attribute grants nothing',
    async (t) => {
      const g = await granted(t, 'identbogus', 'identity:email')
      if (!g) return
      t.fails(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle under identity:email', { body: { handle: t.handle('identbogusnew') } }), 403)
    },
    oauth,
  ),

  sad(
    'no OAuth session may manage app passwords, invites, deletion or the email address',
    async (t) => {
      // These are left to the account's own pages, whatever the app was granted.
      const g = await granted(t, 'refusedall', 'transition:generic transition:email account:email?action=manage account:repo?action=manage account:status?action=manage identity:*')
      if (!g) return t.check(false, 'The server refused a set of every transition, account: and identity: permission.')
      t.fails(await g.call('procedure', 'com.atproto.server.createAppPassword', 'createAppPassword', { body: { name: 'ditto' } }), 403)
      t.fails(await g.call('query', 'com.atproto.server.listAppPasswords', 'listAppPasswords'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.revokeAppPassword', 'revokeAppPassword', { body: { name: 'ditto' } }), 403)
      t.fails(await g.call('query', 'com.atproto.server.getAccountInviteCodes', 'getAccountInviteCodes'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.requestAccountDelete', 'requestAccountDelete'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailUpdate', 'requestEmailUpdate'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.updateEmail', 'updateEmail', { body: { email: t.email('refusedallnew') } }), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.activateAccount', 'activateAccount'), 403)
    },
    oauth,
  ),

  happy(
    'rpc: for the AppView covers preferences and calls proxied there',
    async (t) => {
      const appview = await t.service('appview')
      const aud = `${appview.did}#bsky_appview`
      const g = await granted(t, 'rpcappview', `rpc:app.bsky.actor.getPreferences?aud=${aud} rpc:${LXM}?aud=${aud}`)
      if (!g) return t.check(false, 'The server refused rpc: permissions for the AppView.')
      g.client.headers['atproto-proxy'] = aud
      t.ok(await g.call('query', 'app.bsky.actor.getPreferences', 'getPreferences'))
      t.fails(await g.call('procedure', 'app.bsky.actor.putPreferences', 'putPreferences', { body: { preferences: [] } }), 403)
      // The AppView stand-in does not know the method, so anything but 403 shows the permission let it through.
      const proxied = await g.call('query', LXM, 'a granted method proxied to the AppView')
      t.check(proxied.status !== 403 && proxied.status !== 401, `The granted method proxied to the AppView was refused: ${proxied.status} ${proxied.error ?? ''}`)
      t.fails(await g.call('query', OTHER_LXM, 'another method proxied to the AppView'), 403)
    },
    { needs: ['oauth' as const, 'appview' as const] },
  ),

  happy(
    'rpc: for a labeler covers reports sent to it',
    async (t) => {
      const ozone = await t.service('ozone')
      const aud = `${ozone.did}#atproto_labeler`
      const REPORT = 'com.atproto.moderation.createReport'
      const body = { reasonType: 'com.atproto.moderation.defs#reasonSpam', subject: { $type: 'com.atproto.admin.defs#repoRef', did: 'did:plc:ewvi7nxzyoun6zhxrhs64oiz' } }
      const without = await granted(t, 'reportnone', `rpc:${LXM}?aud=${aud}`)
      if (!without) return t.check(false, 'The server refused an rpc: permission for the labeler.')
      without.client.headers['atproto-proxy'] = aud
      t.fails(await without.call('procedure', REPORT, 'createReport without the permission', { body }), 403)
      const g = await granted(t, 'reportgranted', `rpc:${REPORT}?aud=${aud}`)
      if (!g) return t.check(false, 'The server refused rpc: for createReport.')
      g.client.headers['atproto-proxy'] = aud
      const res = await g.call('procedure', REPORT, 'createReport with the permission', { body })
      t.check(res.status !== 403 && res.status !== 401, `createReport with the permission was refused: ${res.status} ${res.error ?? ''}`)
    },
    { needs: ['oauth' as const, 'ozone' as const] },
  ),
])
