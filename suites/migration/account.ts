// Moves an account between the target and the partner, a second reference PDS, in the order the atproto account
// migration guide gives: service auth, createAccount with the existing DID, importRepo, blobs, preferences, the PLC
// update signed with an emailed code, then activate and deactivate. Preferences are left out: the reference PDS hands
// them to an AppView, which a lean sandbox does not run.

import { happy, sad, suite, type Context } from '../../src/scenario.ts'
import { verifyRepo } from '../../src/verify.ts'

const needs = { needs: ['plc' as const, 'mail' as const, 'partner' as const] }
const NOTE = 'com.example.ditto.note'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

/** An account on `from` with a profile avatar and two notes. */
async function seeded(from: Context, name: string) {
  const s = await from.createAccount(name)
  const auth = { bearer: s.accessJwt }
  const blob = from.ok(await from.procedure('com.atproto.repo.uploadBlob', { label: 'upload avatar', setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
  from.ok(await from.procedure('com.atproto.repo.putRecord', { label: 'write profile', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: 'Mover', avatar: blob.body.blob } } }))
  for (const rkey of ['m1', 'm2']) {
    from.ok(await from.procedure('com.atproto.repo.createRecord', { label: `write ${rkey}`, setup: true, auth, body: { repo: s.did, collection: NOTE, rkey, record: { $type: NOTE, body: rkey } } }))
  }
  return s
}

/** Moves the account from one PDS to the other and checks the result on both and in the PLC directory. */
async function migrate(from: Context, to: Context, name: string) {
  const old = await seeded(from, name)
  const oldAuth = { bearer: old.accessJwt }

  const server = to.ok(await to.query('com.atproto.server.describeServer'))
  const service = from.ok(await from.query('com.atproto.server.getServiceAuth', { auth: oldAuth, query: { aud: server.body.did, lxm: 'com.atproto.server.createAccount' } }))
  const password = to.password(`${name}-new`)
  const created = to.ok(
    await to.procedure('com.atproto.server.createAccount', { label: 'createAccount with the existing DID', auth: { bearer: service.body.token }, body: { did: old.did, handle: to.handle(name), email: old.email, password } }),
  )
  const auth = { bearer: created.body.accessJwt }
  to.check(created.body.did === old.did, `The new account is ${created.body.did}, not the migrating DID.`)

  const before = to.ok(await to.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus before the import', auth }))
  to.check(before.body.activated === false, `The new account is activated before the move (${before.body.activated}).`)

  const repo = from.ok(await from.query('com.atproto.sync.getRepo', { query: { did: old.did } }))
  to.ok(await to.procedure('com.atproto.repo.importRepo', { auth, bytes: { data: repo.bytes!, type: 'application/vnd.ipld.car' } }))

  const missing = to.ok(await to.query('com.atproto.repo.listMissingBlobs', { auth }))
  to.check(missing.body.blobs?.length === 1, `listMissingBlobs lists ${missing.body.blobs?.length} blobs, the repo has 1.`)
  for (const b of missing.body.blobs ?? []) {
    const blob = from.ok(await from.query('com.atproto.sync.getBlob', { query: { did: old.did, cid: b.cid } }))
    to.ok(await to.procedure('com.atproto.repo.uploadBlob', { label: 'upload the missing blob', auth, bytes: { data: blob.bytes!, type: blob.contentType } }))
  }
  const after = to.ok(await to.query('com.atproto.repo.listMissingBlobs', { label: 'listMissingBlobs after the upload', auth }))
  to.check(after.body.blobs?.length === 0, `listMissingBlobs still lists ${after.body.blobs?.length} blobs.`)

  const creds = to.ok(await to.query('com.atproto.identity.getRecommendedDidCredentials', { auth }))
  const mark = await from.mailMark(old.email)
  from.ok(await from.procedure('com.atproto.identity.requestPlcOperationSignature', { auth: oldAuth }))
  const token = await from.mailCode(old.email, mark, /plc/i)
  const signed = from.ok(await from.procedure('com.atproto.identity.signPlcOperation', { auth: oldAuth, body: { token, ...creds.body } }))
  to.ok(await to.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation: signed.body.operation } }))

  to.ok(await to.procedure('com.atproto.server.activateAccount', { auth }))
  from.ok(await from.procedure('com.atproto.server.deactivateAccount', { auth: oldAuth, body: {} }))

  const status = to.ok(await to.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus after the move', auth }))
  const st = status.body
  to.check(st.activated === true && st.validDid === true, `After the move activated is ${st.activated}, validDid ${st.validDid}.`)
  to.check(st.importedBlobs === st.expectedBlobs && st.expectedBlobs === 1, `importedBlobs ${st.importedBlobs}, expectedBlobs ${st.expectedBlobs}.`)

  // The imported commit is still the one the old key signed. The next write is signed with the key the PLC now names.
  to.ok(await to.procedure('com.atproto.repo.createRecord', { label: 'write m3 after the move', auth, body: { repo: old.did, collection: NOTE, rkey: 'm3', record: { $type: NOTE, body: 'm3' } } }))
  const exported = to.ok(await to.query('com.atproto.sync.getRepo', { label: 'getRepo after the move', query: { did: old.did } }))
  const verified = await verifyRepo(exported.bytes, old.did, await to.signingKey(old.did))
  if (!verified.ok) return to.check(false, `The repo does not verify against the DID's new key after a write: ${verified.error}`)
  const records = verified.records.filter((r) => !r.startsWith('app.bsky.actor.profile')).join(', ')
  to.check(records === `${NOTE}/m1,${NOTE}/m2,${NOTE}/m3`.replaceAll(',', ', '), `The moved repo holds ${records}.`)

  const source = from.ok(await from.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus on the old PDS', query: { did: old.did } }))
  from.check(source.body.active === false, `The old PDS still has the repo active (${source.body.active}).`)
}

export default suite('migration.account', [
  happy('an account moves in from another PDS', (t) => migrate(t.partner, t, 'movein'), needs),

  happy('an account moves out to another PDS', (t) => migrate(t, t.partner, 'moveout'), needs),

  sad(
    'createAccount with an existing DID refuses a call without service auth',
    async (t) => {
      const old = await t.partner.createAccount('noauth')
      t.fails(await t.procedure('com.atproto.server.createAccount', { body: { did: old.did, handle: t.handle('noauth'), email: old.email, password: t.password('noauth') } }), 401)
    },
    needs,
  ),

  sad(
    'createAccount with an existing DID refuses a token for another method',
    async (t) => {
      const old = await t.partner.createAccount('wronglxm')
      const server = t.ok(await t.query('com.atproto.server.describeServer'))
      const service = t.partner.ok(await t.partner.query('com.atproto.server.getServiceAuth', { auth: { bearer: old.accessJwt }, query: { aud: server.body.did, lxm: 'com.atproto.repo.createRecord' } }))
      const res = await t.procedure('com.atproto.server.createAccount', { auth: { bearer: service.body.token }, body: { did: old.did, handle: t.handle('wronglxm'), email: old.email, password: t.password('wronglxm') } })
      t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
    },
    needs,
  ),

  sad(
    'createAccount with an existing DID refuses a token for another service',
    async (t) => {
      const old = await t.partner.createAccount('wrongaud')
      const service = t.partner.ok(await t.partner.query('com.atproto.server.getServiceAuth', { auth: { bearer: old.accessJwt }, query: { aud: 'did:web:elsewhere.ditto.test', lxm: 'com.atproto.server.createAccount' } }))
      const res = await t.procedure('com.atproto.server.createAccount', { auth: { bearer: service.body.token }, body: { did: old.did, handle: t.handle('wrongaud'), email: old.email, password: t.password('wrongaud') } })
      t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
    },
    needs,
  ),

  sad(
    "importRepo refuses another account's repo",
    async (t) => {
      const other = await t.partner.createAccount('otherrepo')
      const s = await t.createAccount('importer')
      const repo = t.partner.ok(await t.partner.query('com.atproto.sync.getRepo', { query: { did: other.did } }))
      t.fails(await t.procedure('com.atproto.repo.importRepo', { auth: { bearer: s.accessJwt }, bytes: { data: repo.bytes!, type: 'application/vnd.ipld.car' } }), 400)
    },
    { ...needs, quirk: "The reference PDS accepts a CAR whose commit is another account's, signed by another key." },
  ),
])
