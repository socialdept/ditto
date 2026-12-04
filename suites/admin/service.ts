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
])
