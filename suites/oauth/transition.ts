// The base and transition scopes of OAuth: `atproto` alone, and `transition:generic`, `transition:email` and
// `transition:chat.bsky`, which stand in for the access an app password gives while apps move to granular permissions.
// Each scenario signs in for one set of scopes and holds the session to it. A call outside the grant answers 403.
//
// transition:generic covers records, blobs and service auth for everything outside chat.bsky. It does not cover the
// email, account status or identity changes, which need their own account: and identity: permissions.

import { happy, sad, suite } from '../../src/scenario.ts'
import { NOTE, POST, granted } from '../../src/scope-session.ts'

const oauth = { needs: ['oauth' as const] }
const AUD = 'did:web:service.ditto.test#ditto_svc'
const LXM = 'com.example.ditto.ping'
const CHAT_AUD = 'did:web:api.bsky.chat#bsky_chat'
const CHAT_LXM = 'chat.bsky.convo.getLog'
const TEXT = { data: new TextEncoder().encode('ditto'), type: 'text/plain' }

export default suite('oauth.transition', [
  sad(
    'atproto alone reads the session and changes nothing',
    async (t) => {
      const g = await granted(t, 'baseonly', 'atproto')
      if (!g) return t.check(false, 'The server refused atproto.')
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.did === g.account.did, 'getSession named another account.')
      t.check(session.body?.email === undefined, 'getSession showed the email without an email permission.')
      t.fails(await g.write(NOTE, 'refused', 'createRecord'), 403)
      t.fails(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob', { bytes: TEXT }), 403)
      t.fails(await g.serviceAuth(AUD, LXM, 'getServiceAuth'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }), 403)
      t.fails(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('baseonlynew') } }), 403)
      // These need no permission beyond atproto.
      t.ok(await g.call('query', 'com.atproto.server.checkAccountStatus', 'checkAccountStatus'))
      t.ok(await g.call('query', 'com.atproto.identity.getRecommendedDidCredentials', 'getRecommendedDidCredentials'))
      t.ok(await g.call('query', 'com.atproto.repo.listMissingBlobs', 'listMissingBlobs'))
    },
    oauth,
  ),

  happy(
    'transition:generic writes any record and uploads any blob',
    async (t) => {
      const g = await granted(t, 'genericrepo', 'atproto transition:generic')
      if (!g) return t.check(false, 'The server refused transition:generic.')
      t.ok(await g.write(NOTE, 'note', 'createRecord of a note'))
      t.ok(await g.write(POST, 'post', 'createRecord of a post'))
      const repo = g.account.did
      t.ok(await g.call('procedure', 'com.atproto.repo.putRecord', 'putRecord over the note', { body: { repo, collection: NOTE, rkey: 'note', record: { $type: NOTE, body: 'changed' } } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.deleteRecord', 'deleteRecord of the note', { body: { repo, collection: NOTE, rkey: 'note' } }))
      t.ok(await g.call('procedure', 'com.atproto.repo.uploadBlob', 'uploadBlob of plain text', { bytes: TEXT }))
    },
    oauth,
  ),

  happy(
    'transition:generic signs service auth for any method outside chat',
    async (t) => {
      const g = await granted(t, 'genericrpc', 'atproto transition:generic')
      if (!g) return t.check(false, 'The server refused transition:generic.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for a method outside chat'))
      t.fails(await g.serviceAuth(CHAT_AUD, CHAT_LXM, 'getServiceAuth for a chat method'), 403)
    },
    oauth,
  ),

  sad(
    'transition:generic leaves out the email, account status and identity',
    async (t) => {
      const g = await granted(t, 'genericlimits', 'atproto transition:generic')
      if (!g) return t.check(false, 'The server refused transition:generic.')
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === undefined, 'getSession showed the email under transition:generic.')
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }), 403)
      t.fails(await g.call('procedure', 'com.atproto.identity.updateHandle', 'updateHandle', { body: { handle: t.handle('genericlimitsnew') } }), 403)
      t.fails(await g.call('procedure', 'com.atproto.repo.importRepo', 'importRepo', { bytes: { data: new Uint8Array(), type: 'application/vnd.ipld.car' } }), 403)
    },
    oauth,
  ),

  happy(
    'transition:email shows the email in the session',
    async (t) => {
      const g = await granted(t, 'transemail', 'atproto transition:email')
      if (!g) return t.check(false, 'The server refused transition:email.')
      const session = t.ok(await g.call('query', 'com.atproto.server.getSession', 'getSession'))
      t.check(session.body?.email === g.account.email, 'getSession left out the email under transition:email.')
      t.fails(await g.write(NOTE, 'refused', 'createRecord'), 403)
      t.fails(await g.call('procedure', 'com.atproto.server.requestEmailConfirmation', 'requestEmailConfirmation'), 403)
    },
    oauth,
  ),

  happy(
    'transition:chat.bsky signs service auth for chat only',
    async (t) => {
      const g = await granted(t, 'transchat', 'atproto transition:chat.bsky')
      if (!g) return t.check(false, 'The server refused transition:chat.bsky.')
      t.ok(await g.serviceAuth(CHAT_AUD, CHAT_LXM, 'getServiceAuth for a chat method'))
      t.fails(await g.serviceAuth(AUD, LXM, 'getServiceAuth for a method outside chat'), 403)
      t.fails(await g.write(NOTE, 'refused', 'createRecord'), 403)
    },
    oauth,
  ),

  happy(
    'transition:generic with transition:chat.bsky signs service auth for both',
    async (t) => {
      const g = await granted(t, 'transboth', 'atproto transition:generic transition:chat.bsky')
      if (!g) return t.check(false, 'The server refused transition:generic with transition:chat.bsky.')
      t.ok(await g.serviceAuth(AUD, LXM, 'getServiceAuth for a method outside chat'))
      t.ok(await g.serviceAuth(CHAT_AUD, CHAT_LXM, 'getServiceAuth for a chat method'))
    },
    oauth,
  ),

  happy(
    'transition:generic with account:status deactivates the account',
    async (t) => {
      // What an app moving an account to another server asks the old one for.
      const g = await granted(t, 'transstatus', 'atproto transition:generic account:status?action=manage')
      if (!g) return t.check(false, 'The server refused transition:generic with account:status?action=manage.')
      t.ok(await g.call('procedure', 'com.atproto.server.deactivateAccount', 'deactivateAccount', { body: {} }))
    },
    oauth,
  ),
  sad(
    'an unknown transition scope grants nothing',
    async (t) => {
      const g = await granted(t, 'transbogus', 'atproto transition:bogus')
      if (!g) return
      t.fails(await g.write(NOTE, 'refused', 'createRecord under transition:bogus'), 403)
    },
    oauth,
  ),
])
