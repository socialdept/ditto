// Moderation through the PDS's moderation service: the same admin methods as admin.moderation, called with service
// auth signed as did:web:ozone.ditto.test, which the PDS is set up to trust, as Ozone calls them.

import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'ozone' as const] }
const NOTE = 'com.example.ditto.note'
const UPDATE = 'com.atproto.admin.updateSubjectStatus'
const STATUS = 'com.atproto.admin.getSubjectStatus'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

const repoRef = (did: string) => ({ $type: 'com.atproto.admin.defs#repoRef', did })
const takedown = (applied: boolean) => ({ applied, ref: applied ? 'ditto-ozone' : undefined })

/** Signs calls as the moderation service, for the PDS under test. */
async function moderator(t: Context) {
  const ozone = await t.service('ozone')
  const aud = t.ok(await t.query('com.atproto.server.describeServer', { setup: true })).body.did as string
  return { ozone, aud, auth: async (lxm: string) => ({ bearer: await ozone.serviceAuth(aud, lxm) }) }
}

export default suite('admin.service', [
  happy(
    'a repo takedown by the moderation service stops sign-in and sync until it is lifted',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svctake')
      t.ok(await t.procedure(UPDATE, { label: 'take down', auth: await mod.auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(true) } }))
      const status = t.ok(await t.query(STATUS, { auth: await mod.auth(STATUS), query: { did: s.did } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      const repo = t.ok(await t.query('com.atproto.sync.getRepoStatus', { query: { did: s.did } }))
      t.check(repo.body.active === false, `getRepoStatus says active is ${repo.body.active}.`)
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession while taken down', body: { identifier: s.handle, password: s.password } }), 401)
      t.ok(await t.procedure(UPDATE, { label: 'lift the takedown', auth: await mod.auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(false) } }))
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession after lifting', body: { identifier: s.handle, password: s.password } }))
    },
    needs,
  ),

  happy(
    'a record takedown by the moderation service hides the record until it is lifted',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcrec')
      const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'x', record: { $type: NOTE, body: 'x' } } }))
      const subject = { $type: 'com.atproto.repo.strongRef', uri: created.body.uri, cid: created.body.cid }
      t.ok(await t.procedure(UPDATE, { label: 'take down', auth: await mod.auth(UPDATE), body: { subject, takedown: takedown(true) } }))
      const status = t.ok(await t.query(STATUS, { auth: await mod.auth(STATUS), query: { uri: created.body.uri } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      const hidden = await t.query('com.atproto.repo.getRecord', { label: 'getRecord while taken down', query: { repo: s.did, collection: NOTE, rkey: 'x' } })
      t.check(hidden.status >= 400, `getRecord still serves the record (${hidden.status}).`)
      t.ok(await t.procedure(UPDATE, { label: 'lift the takedown', auth: await mod.auth(UPDATE), body: { subject, takedown: takedown(false) } }))
      t.ok(await t.query('com.atproto.repo.getRecord', { label: 'getRecord after lifting', query: { repo: s.did, collection: NOTE, rkey: 'x' } }))
    },
    needs,
  ),

  happy(
    'a blob takedown by the moderation service stops getBlob',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcblob')
      const auth = { bearer: s.accessJwt }
      const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await t.procedure('com.atproto.repo.putRecord', { setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: up.body.blob } } }))
      const cid = up.body.blob.ref.$link
      t.ok(await t.procedure(UPDATE, { label: 'take down', auth: await mod.auth(UPDATE), body: { subject: { $type: 'com.atproto.admin.defs#repoBlobRef', did: s.did, cid }, takedown: takedown(true) } }))
      const res = await t.query('com.atproto.sync.getBlob', { label: 'getBlob while taken down', query: { did: s.did, cid } })
      t.check(res.status >= 400, `getBlob still serves the blob (${res.status}).`)
    },
    needs,
  ),

  sad(
    'a moderation service token for another audience is refused',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcaud')
      const bearer = await mod.ozone.serviceAuth('did:web:elsewhere.ditto.test', UPDATE)
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
    },
    needs,
  ),

  sad(
    'an expired moderation service token is refused',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcexp')
      const bearer = await mod.ozone.serviceAuth(mod.aud, UPDATE, { expiresInSec: -120 })
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
    },
    needs,
  ),

  sad(
    'a moderation service token for another method is refused',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svclxm')
      const bearer = await mod.ozone.serviceAuth(mod.aud, STATUS)
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
    },
    needs,
  ),

  sad(
    'the moderation service cannot call the methods only the admin password opens',
    async (t) => {
      // The reference opens these to its admin password and to nothing else, so a moderation token is not enough.
      const mod = await moderator(t)
      const s = await t.createAccount('svcnoadmin')
      const calls: [string, unknown][] = [
        ['com.atproto.admin.deleteAccount', { did: s.did }],
        ['com.atproto.admin.updateAccountPassword', { did: s.did, password: t.password('svcnoadmin2') }],
        ['com.atproto.admin.updateAccountEmail', { account: s.did, email: t.email('svcnoadmin2') }],
        ['com.atproto.admin.updateAccountHandle', { did: s.did, handle: t.handle('svcnoadmin2') }],
        ['com.atproto.server.createInviteCode', { useCount: 1 }],
      ]
      for (const [nsid, body] of calls) t.fails(await t.procedure(nsid, { auth: await mod.auth(nsid), body }), 401)
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the unchanged password', body: { identifier: s.handle, password: s.password } }))
    },
    needs,
  ),

  happy(
    'the moderation service can call the other moderator methods',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcother')
      t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: await mod.auth('com.atproto.admin.getAccountInfo'), query: { did: s.did } }))
      t.ok(await t.query('com.atproto.admin.getAccountInfos', { auth: await mod.auth('com.atproto.admin.getAccountInfos'), query: { dids: [s.did] } }))
      t.ok(await t.query('com.atproto.admin.getInviteCodes', { auth: await mod.auth('com.atproto.admin.getInviteCodes') }))
      t.ok(await t.procedure('com.atproto.admin.disableAccountInvites', { auth: await mod.auth('com.atproto.admin.disableAccountInvites'), body: { account: s.did } }))
      t.ok(await t.procedure('com.atproto.admin.enableAccountInvites', { auth: await mod.auth('com.atproto.admin.enableAccountInvites'), body: { account: s.did } }))
      t.ok(await t.procedure('com.atproto.admin.disableInviteCodes', { auth: await mod.auth('com.atproto.admin.disableInviteCodes'), body: { codes: [], accounts: [] } }))
      t.ok(await t.procedure('com.atproto.admin.sendEmail', { auth: await mod.auth('com.atproto.admin.sendEmail'), body: { recipientDid: s.did, senderDid: mod.ozone.did, subject: 'ditto', content: 'A message from the moderation service.' } }))
    },
    needs,
  ),

  happy(
    'the moderation service can sign as its labeler with the #atproto_label key',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svclabel')
      const auth = async (lxm: string) => ({ bearer: await mod.ozone.serviceAuth(mod.aud, lxm, { iss: `${mod.ozone.did}#atproto_labeler`, signingKey: mod.ozone.labelKey }) })
      t.ok(await t.procedure(UPDATE, { label: 'take down as the labeler', auth: await auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(true) } }))
      const status = t.ok(await t.query(STATUS, { auth: await auth(STATUS), query: { did: s.did } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      t.ok(await t.procedure(UPDATE, { label: 'lift the takedown', auth: await auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(false) } }))
    },
    needs,
  ),

  sad(
    'a token from the labeler signed with the #atproto key is refused',
    async (t) => {
      // <did>#atproto_labeler is checked against the #atproto_label key, so the DID's other key does not sign for it.
      const mod = await moderator(t)
      const s = await t.createAccount('svclabelkey')
      const bearer = await mod.ozone.serviceAuth(mod.aud, UPDATE, { iss: `${mod.ozone.did}#atproto_labeler` })
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
    },
    needs,
  ),

  sad(
    'a moderation service token without a method is refused',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcnolxm')
      const bearer = await mod.ozone.serviceAuth(mod.aud, null)
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
    },
    needs,
  ),

  sad(
    "an account's own service token cannot call a moderator method",
    async (t) => {
      // getServiceAuth signs with the account's key for any audience, the PDS included. Only the moderation service's
      // DID is trusted on the moderator methods.
      const mod = await moderator(t)
      const s = await t.createAccount('svcself')
      const minted = await t.query('com.atproto.server.getServiceAuth', { label: 'getServiceAuth for the PDS', auth: { bearer: s.accessJwt }, query: { aud: mod.aud, lxm: STATUS } })
      if (minted.status !== 200) return t.skip(`getServiceAuth refuses a token for ${STATUS} (${minted.status}), so there is no token to try.`)
      t.fails(await t.query(STATUS, { auth: { bearer: minted.body.token }, query: { did: s.did } }), 401)
    },
    needs,
  ),

  sad(
    'a moderation service token does not open a taken-down repo to sync',
    async (t) => {
      // The reference opens a taken-down repo to its admin password only. The moderation service reads through the
      // admin methods, not through sync.
      const mod = await moderator(t)
      const s = await t.createAccount('svcread')
      t.ok(await t.procedure(UPDATE, { label: 'take down', setup: true, auth: await mod.auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(true) } }))
      for (const nsid of ['com.atproto.sync.getLatestCommit', 'com.atproto.sync.getRepo']) {
        const res = await t.query(nsid, { label: `${nsid} as the moderation service`, auth: await mod.auth(nsid), query: { did: s.did } })
        t.check(res.status >= 400, `${nsid} serves the taken-down repo to the moderation service (${res.status}).`)
      }
      t.ok(await t.procedure(UPDATE, { label: 'lift the takedown', setup: true, auth: await mod.auth(UPDATE), body: { subject: repoRef(s.did), takedown: takedown(false) } }))
    },
    needs,
  ),

  sad(
    'a moderation service token does not open a deactivated repo to sync',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcdeact')
      t.ok(await t.procedure('com.atproto.server.deactivateAccount', { setup: true, auth: { bearer: s.accessJwt }, body: {} }))
      const LATEST = 'com.atproto.sync.getLatestCommit'
      const res = await t.query(LATEST, { label: 'getLatestCommit as the moderation service', auth: await mod.auth(LATEST), query: { did: s.did } })
      t.check(res.status >= 400, `getLatestCommit serves the deactivated repo to the moderation service (${res.status}).`)
    },
    needs,
  ),

  sad(
    'a moderation service token does not get a taken-down blob',
    async (t) => {
      const mod = await moderator(t)
      const s = await t.createAccount('svcblobread')
      const auth = { bearer: s.accessJwt }
      const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await t.procedure('com.atproto.repo.putRecord', { setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: up.body.blob } } }))
      const cid = up.body.blob.ref.$link
      t.ok(await t.procedure(UPDATE, { label: 'take down', setup: true, auth: await mod.auth(UPDATE), body: { subject: { $type: 'com.atproto.admin.defs#repoBlobRef', did: s.did, cid }, takedown: takedown(true) } }))
      const GET = 'com.atproto.sync.getBlob'
      const res = await t.query(GET, { label: 'getBlob as the moderation service', auth: await mod.auth(GET), query: { did: s.did, cid } })
      t.check(res.status >= 400, `getBlob serves the taken-down blob to the moderation service (${res.status}).`)
    },
    needs,
  ),

  happy(
    "a token signed with the moderation service's new key works after it rotates, and the old key stops working",
    async (t) => {
      // A PDS caches the service's DID document, so the first token with the new key fails against the cached key. The
      // reference then fetches the document again before refusing. This runs alone, since every scenario shares Ozone.
      const mod = await moderator(t)
      const s = await t.createAccount('svcrotate')
      t.ok(await t.query(STATUS, { label: 'getSubjectStatus with the current key', auth: await mod.auth(STATUS), query: { did: s.did } }))
      const old = mod.ozone.signingKey
      await mod.ozone.rotateKey()
      t.ok(await t.query(STATUS, { label: 'getSubjectStatus with the new key', auth: await mod.auth(STATUS), query: { did: s.did } }))
      const stale = await mod.ozone.serviceAuth(mod.aud, STATUS, { signingKey: old })
      t.fails(await t.query(STATUS, { label: 'getSubjectStatus with the old key', auth: { bearer: stale }, query: { did: s.did } }), 401)
    },
    { ...needs, alone: true },
  ),
])
