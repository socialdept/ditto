// OAuth scopes asked for together, the way apps ask for them. A session holds the union of its permissions: each one
// still grants what it grants alone, none takes anything away from another, and nothing outside all of them is granted.
// A call outside the grant answers 403.

import { happy, sad, suite } from '../../src/scenario.ts'
import { NOTE, POST, granted } from '../../src/scope-session.ts'

const oauth = { needs: ['oauth' as const] }
const LIKE = 'app.bsky.feed.like'
const AUD = 'did:web:service.ditto.test#ditto_svc'
const OTHER_AUD = 'did:web:other.ditto.test#ditto_svc'
const LXM = 'com.example.ditto.ping'
const OTHER_LXM = 'com.example.ditto.pong'
const CHAT_AUD = 'did:web:api.bsky.chat#bsky_chat'
const CHAT_LXM = 'chat.bsky.convo.getLog'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const TEXT = { data: new TextEncoder().encode('ditto'), type: 'text/plain' }
const EMPTY_CAR = { data: new Uint8Array(), type: 'application/vnd.ipld.car' }

export default suite('oauth.combinations', [
  happy(
    'granular permissions for a posting app grant each part and nothing more',
    async (t) => {
      const g = await granted(t, 'comboposting', `atproto repo:${POST} repo:${LIKE}?action=create blob:image/* rpc:${LXM}?aud=${AUD}`)
      if (!g) return t.check(false, 'The server refused a set of repo:, blob: and rpc: permissions.')
      t.ok(await g.write(POST, 'post', 'createRecord of a post'))
      const like = t.ok(await g.call('procedure', 'com.atproto.repo.createRecord', 'createRecord of a like', { body: { repo: g.account.did, collection: LIKE, record: { $type: LIKE, subject: { uri: `at://${g.account.did}/${POST}/post`, cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm' }, createdAt: '2026-12-02T00:00:00.000Z' } } }))
      t.fails(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord of the like', { body: { repo: g.account.did, collection: LIKE, rkey: String(like.body?.uri ?? '').split('/').pop() } }), 403)
      t.fails(await g.write(NOTE, 'note', 'createRecord in a collection no permission names'), 403)
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob of a PNG', { bytes: { data: PNG, type: 'image/png' } }))
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob of plain text', { bytes: TEXT }), 403)
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for the granted pair'))
      t.fails(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth for another method'), 403)
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === undefined, 'getSession showed the email without an email permission.')
    },
    oauth,
  ),

  happy(
    'two repo: permissions for one collection add their actions together',
    async (t) => {
      const g = await granted(t, 'comboactions', `atproto repo:${NOTE}?action=create repo:${NOTE}?action=delete`)
      if (!g) return t.check(false, 'The server refused two repo: permissions for one collection.')
      t.ok(await g.write(NOTE, 'made', 'createRecord'))
      t.fails(await g.call('procedure', 'com.atproto.repo.putRecord', 'putRecord over the record', { body: { repo: g.account.did, collection: NOTE, rkey: 'made', record: { $type: NOTE, body: 'changed' } } }), 403)
      t.ok(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord of the record', { body: { repo: g.account.did, collection: NOTE, rkey: 'made' } }))
    },
    oauth,
  ),

  happy(
    'two blob: permissions accept both types',
    async (t) => {
      const g = await granted(t, 'comboblobs', 'atproto blob:image/png blob:text/plain')
      if (!g) return t.check(false, 'The server refused two blob: permissions.')
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as image/png', { bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as text/plain', { bytes: TEXT }))
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob as video/mp4', { bytes: { data: PNG, type: 'video/mp4' } }), 403)
    },
    oauth,
  ),

  happy(
    'rpc: permissions for different audiences each keep their own method',
    async (t) => {
      const g = await granted(t, 'comborpc', `atproto rpc:${LXM}?aud=${AUD} rpc:${OTHER_LXM}?aud=${OTHER_AUD}`)
      if (!g) return t.check(false, 'The server refused two rpc: permissions.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for the first pair'))
      t.ok(await g.serviceAuth(OTHER_AUD, OTHER_LXM, 'getServiceAuth for the second pair'))
      t.fails(await g.serviceAuth(AUD, OTHER_LXM, 'getServiceAuth mixing the first audience and the second method'), 403)
      t.fails(await g.serviceAuth(OTHER_AUD, LXM, 'getServiceAuth mixing the second audience and the first method'), 403)
    },
    oauth,
  ),

  happy(
    'account:email read and manage together allow managing',
    async (t) => {
      const g = await granted(t, 'comboemail', 'atproto account:email account:email?action=manage')
      if (!g) return t.check(false, 'The server refused account:email with and without manage.')
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === g.account.email, 'getSession left out the email.')
      t.ok(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation'))
    },
    oauth,
  ),

  happy(
    'transition:generic with account:email writes and shows the email',
    async (t) => {
      const g = await granted(t, 'combogenericemail', 'atproto transition:generic account:email')
      if (!g) return t.check(false, 'The server refused transition:generic with account:email.')
      t.ok(await g.write(NOTE, 'note', 'createRecord'))
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === g.account.email, 'getSession left out the email.')
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation with read granted'), 403)
    },
    oauth,
  ),

  happy(
    'transition:generic with transition:email writes and shows the email',
    async (t) => {
      const g = await granted(t, 'combotransemail', 'atproto transition:generic transition:email')
      if (!g) return t.check(false, 'The server refused transition:generic with transition:email.')
      t.ok(await g.write(NOTE, 'note', 'createRecord'))
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === g.account.email, 'getSession left out the email.')
      t.fails(await g.serviceAuth(CHAT_AUD, CHAT_LXM, 'getServiceAuth for a chat method'), 403)
    },
    oauth,
  ),

  happy(
    'transition:generic with granular permissions grants their union',
    async (t) => {
      // Granular permissions next to transition:generic add what it leaves out.
      const g = await granted(t, 'combomixed', `atproto transition:generic identity:handle rpc:${CHAT_LXM}?aud=${CHAT_AUD}`)
      if (!g) return t.check(false, 'The server refused transition:generic with identity:handle and a chat rpc: permission.')
      t.ok(await g.write(NOTE, 'note', 'createRecord'))
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for a method outside chat'))
      t.ok(await g.serviceAuth(CHAT_AUD, CHAT_LXM, 'getServiceAuth for the granted chat method'))
      t.fails(await g.serviceAuth(CHAT_AUD, 'chat.bsky.convo.sendMessage', 'getServiceAuth for another chat method'), 403)
      t.ok(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('combomixednew') } }))
    },
    oauth,
  ),

  happy(
    'moving away: transition:generic, identity:* and account:status',
    async (t) => {
      // What an app moving an account to another server asks the old server for: sign the identity over, then deactivate.
      const g = await granted(t, 'combomoveout', 'atproto transition:generic identity:* account:status?action=manage')
      if (!g) return t.check(false, 'The server refused transition:generic with identity:* and account:status?action=manage.')
      t.ok(await g.write(NOTE, 'note', 'createRecord'))
      t.ok(await g.call('procedure', 'com.atproto.identity.requestPlcOperationSignature', 'requestPlcOperationSignature'))
      t.fails(await g.call('procedure', 'com.atproto.server.activateAccount', 'activateAccount'), 403)
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
    },
    oauth,
  ),

  happy(
    'account:repo and account:status with manage reach both methods',
    async (t) => {
      const g = await granted(t, 'comboaccount', 'atproto account:repo?action=manage account:status?action=manage')
      if (!g) return t.check(false, 'The server refused account:repo and account:status with manage.')
      // An empty CAR is refused as input, which shows the permission was enough to reach it.
      const res = await g.call('procedure', 'com.atproto.repo.importRepo', 'importRepo of an empty CAR', { bytes: EMPTY_CAR })
      t.check(res.status !== 403 && res.status !== 401, `importRepo with account:repo?action=manage was refused: ${res.status} ${res.error ?? ''}`)
      t.fails(await g.write(NOTE, 'note', 'createRecord without a repo: permission'), 403)
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
    },
    oauth,
  ),

  happy(
    'identity:handle with repo: changes the handle and writes its collection',
    async (t) => {
      const g = await granted(t, 'comboident', `atproto identity:handle repo:${NOTE}`)
      if (!g) return t.check(false, `The server refused identity:handle with repo:${NOTE}.`)
      t.ok(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('comboidentnew') } }))
      t.ok(await g.write(NOTE, 'note', 'createRecord'))
      t.fails(await g.call('procedure', 'com.atproto.identity.requestPlcOperationSignature', 'requestPlcOperationSignature'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }), 403)
    },
    oauth,
  ),

  sad(
    'an invalid permission next to valid ones takes nothing away from them',
    async (t) => {
      // rpc:*?aud=* is invalid. Ignored, the rest of the set still grants. A server may refuse the whole request instead.
      const g = await granted(t, 'comboinvalid', `atproto repo:${NOTE} rpc:*?aud=*`)
      if (!g) return
      t.ok(await g.write(NOTE, 'note', 'createRecord in the granted collection'))
      t.fails(await g.serviceAuth(AUD, LXM, 'getServiceAuth under rpc:*?aud=*'), 403)
    },
    oauth,
  ),
])
