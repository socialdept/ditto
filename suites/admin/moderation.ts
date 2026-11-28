import { happy, sad, suite } from '../../src/scenario.ts'

const admin = { needs: ['admin' as const] }
const NOTE = 'com.example.ditto.note'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

const repoRef = (did: string) => ({ $type: 'com.atproto.admin.defs#repoRef', did })
const takedown = (applied: boolean) => ({ applied, ref: applied ? 'ditto-takedown' : undefined })

export default suite('admin.moderation', [
  happy(
    'getSubjectStatus of an untouched account has no takedown',
    async (t) => {
      const s = await t.createAccount('clean')
      const res = t.ok(await t.query('com.atproto.admin.getSubjectStatus', { auth: t.admin(), query: { did: s.did } }))
      t.check(!res.body.takedown?.applied, 'The account shows a takedown.')
    },
    admin,
  ),

  happy(
    'a repo takedown stops sign-in and sync until it is lifted',
    async (t) => {
      const s = await t.createAccount('takendown')
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { label: 'take down', auth: t.admin(), body: { subject: repoRef(s.did), takedown: takedown(true) } }))
      const status = t.ok(await t.query('com.atproto.admin.getSubjectStatus', { auth: t.admin(), query: { did: s.did } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      const repo = t.ok(await t.query('com.atproto.sync.getRepoStatus', { query: { did: s.did } }))
      t.check(repo.body.active === false, `getRepoStatus says active is ${repo.body.active}.`)
      t.fails(await t.query('com.atproto.sync.getRepo', { query: { did: s.did } }), 400)
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession while taken down', body: { identifier: s.handle, password: s.password } }), 401)
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { label: 'lift the takedown', auth: t.admin(), body: { subject: repoRef(s.did), takedown: takedown(false) } }))
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession after lifting', body: { identifier: s.handle, password: s.password } }))
    },
    admin,
  ),

  happy(
    'a record takedown hides the record',
    async (t) => {
      const s = await t.createAccount('rectake')
      const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'x', record: { $type: NOTE, body: 'x' } } }))
      const subject = { $type: 'com.atproto.repo.strongRef', uri: created.body.uri, cid: created.body.cid }
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { auth: t.admin(), body: { subject, takedown: takedown(true) } }))
      const status = t.ok(await t.query('com.atproto.admin.getSubjectStatus', { auth: t.admin(), query: { uri: created.body.uri } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      const res = await t.query('com.atproto.repo.getRecord', { label: 'getRecord while taken down', query: { repo: s.did, collection: NOTE, rkey: 'x' } })
      t.check(res.status >= 400, `getRecord still serves the record (${res.status}).`)
    },
    admin,
  ),

  happy(
    'a blob takedown stops getBlob',
    async (t) => {
      const s = await t.createAccount('blobtake')
      const auth = { bearer: s.accessJwt }
      const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await t.procedure('com.atproto.repo.putRecord', { setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: up.body.blob } } }))
      const cid = up.body.blob.ref.$link
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { auth: t.admin(), body: { subject: { $type: 'com.atproto.admin.defs#repoBlobRef', did: s.did, cid }, takedown: takedown(true) } }))
      const status = t.ok(await t.query('com.atproto.admin.getSubjectStatus', { auth: t.admin(), query: { did: s.did, blob: cid } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      const res = await t.query('com.atproto.sync.getBlob', { label: 'getBlob while taken down', query: { did: s.did, cid } })
      t.check(res.status >= 400, `getBlob still serves the blob (${res.status}).`)
    },
    admin,
  ),

  sad('updateSubjectStatus refuses a call without auth', async (t) => {
    const s = await t.createAccount('noauthmod')
    t.fails(await t.procedure('com.atproto.admin.updateSubjectStatus', { body: { subject: repoRef(s.did), takedown: takedown(true) } }), 401)
  }),

  sad("updateSubjectStatus refuses a user's own token", async (t) => {
    const s = await t.createAccount('selfmod')
    const res = await t.procedure('com.atproto.admin.updateSubjectStatus', { auth: { bearer: s.accessJwt }, body: { subject: repoRef(s.did), takedown: takedown(true) } })
    t.check(res.status === 401 || res.status === 403, `Expected 401 or 403, got ${res.status}.`)
  }),

  sad(
    'updateSubjectStatus refuses a subject of an unknown type',
    async (t) => {
      const s = await t.createAccount('badsubj')
      t.fails(await t.procedure('com.atproto.admin.updateSubjectStatus', { auth: t.admin(), body: { subject: { $type: 'com.example.unknown', did: s.did }, takedown: takedown(true) } }), 400)
    },
    admin,
  ),
])
