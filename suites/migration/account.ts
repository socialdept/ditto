// Moves an account between the target and the partner, a second reference PDS, the way PDS MOOver does
// (@pds-moover/moover, Migrator.migrate and signPlcOperation). That is the migration tool people use, so its calls are
// the ones a PDS has to answer:
//
// 1. getServiceAuth on the old PDS for the new PDS's createAccount.
// 2. createAccount on the new PDS with the existing DID, then createSession there with the DID and password.
// 3. getRepo from the old PDS, importRepo on the new one.
// 4. Every blob listed by sync.listBlobs on the old PDS, then a listMissingBlobs catch-up.
// 5. Preferences.
// 6. requestPlcOperationSignature and signPlcOperation on the old PDS, with the user's own rotation key in front of the
//    new PDS's, submitPlcOperation on the new PDS.
// 7. activateAccount on the new PDS, deactivateAccount on the old one.
//
// A rerun after an interruption finds the account through describeRepo or AlreadyExists, signs in, and catches the repo
// up with getRepo since the new PDS's revision. The new PDS signs its own commit on import, so the revisions never match
// the old PDS's and the catch-up is checked by record count.

import { Secp256k1Keypair } from '@atproto/crypto'
import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'
import { verifyRepo } from '../../src/verify.ts'

const needs = { needs: ['plc' as const, 'mail' as const, 'partner' as const] }
const NOTE = 'com.example.ditto.note'
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const PREFS = [{ $type: 'app.bsky.actor.defs#adultContentPref', enabled: false }]
const CAR = 'application/vnd.ipld.car'

const note = (from: Context, s: Session, rkey: string, setup = true) =>
  from.procedure('com.atproto.repo.createRecord', { label: `write ${rkey}`, setup, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey, record: { $type: NOTE, body: rkey } } })

/** An account on `from` with a profile avatar, two notes and preferences. */
async function seeded(from: Context, name: string) {
  const s = await from.createAccount(name)
  const auth = { bearer: s.accessJwt }
  const blob = from.ok(await from.procedure('com.atproto.repo.uploadBlob', { label: 'upload avatar', setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
  from.ok(await from.procedure('com.atproto.repo.putRecord', { label: 'write profile', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: 'Mover', avatar: blob.body.blob } } }))
  for (const rkey of ['m1', 'm2']) from.ok(await note(from, s, rkey))
  from.ok(await from.procedure('app.bsky.actor.putPreferences', { label: 'write preferences', setup: true, auth, body: { preferences: PREFS } }))
  return s
}

/** Steps 1 and 2: the account on the new PDS, still deactivated, and a session for it. */
async function create(from: Context, to: Context, old: Session, name: string) {
  const exists = await to.query('com.atproto.repo.describeRepo', { label: 'describeRepo before the move', query: { repo: old.did } })
  to.check(exists.status >= 400, `describeRepo finds ${old.did} on the new PDS before the move.`)
  const server = to.ok(await to.query('com.atproto.server.describeServer'))
  const service = from.ok(await from.query('com.atproto.server.getServiceAuth', { auth: { bearer: old.accessJwt }, query: { aud: server.body.did, lxm: 'com.atproto.server.createAccount' } }))
  const password = to.password(`${name}-new`)
  const created = to.ok(
    await to.procedure('com.atproto.server.createAccount', { label: 'createAccount with the existing DID', auth: { bearer: service.body.token }, body: { did: old.did, handle: to.handle(name), email: old.email, password } }),
  )
  to.check(created.body.did === old.did, `The new account is ${created.body.did}, not the migrating DID.`)
  const session = to.ok(await to.procedure('com.atproto.server.createSession', { label: 'createSession on the new PDS while deactivated', body: { identifier: old.did, password } }))
  return { auth: { bearer: session.body.accessJwt as string }, password, service: server.body.did as string }
}

/** Step 4: copies every blob the old PDS lists, as MOOver does before its catch-up. */
async function copyBlobs(from: Context, to: Context, did: string, auth: { bearer: string }) {
  let cursor: string | undefined
  do {
    // Only the first page is recorded: whether a last page carries a cursor differs between implementations.
    const page = from.ok(await from.query('com.atproto.sync.listBlobs', { quiet: !!cursor, query: { did, limit: 100, ...(cursor ? { cursor } : {}) } }))
    for (const cid of page.body.cids ?? []) {
      const blob = from.ok(await from.query('com.atproto.sync.getBlob', { query: { did, cid } }))
      to.ok(await to.procedure('com.atproto.repo.uploadBlob', { label: 'upload a blob', auth, bytes: { data: blob.bytes!, type: blob.contentType ?? 'application/octet-stream' } }))
    }
    cursor = page.body.cursor
  } while (cursor)
}

/** Moves the account from one PDS to the other and checks the result on both and in the PLC directory. */
async function migrate(from: Context, to: Context, name: string) {
  const old = await seeded(from, name)
  const oldAuth = { bearer: old.accessJwt }
  const { auth } = await create(from, to, old, name)

  const before = to.ok(await to.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus before the import', auth }))
  to.check(before.body.activated === false, `The new account is activated before the move (${before.body.activated}).`)

  const repo = from.ok(await from.query('com.atproto.sync.getRepo', { query: { did: old.did } }))
  to.ok(await to.procedure('com.atproto.repo.importRepo', { auth, bytes: { data: repo.bytes!, type: CAR } }))

  await copyBlobs(from, to, old.did, auth)
  const missing = to.ok(await to.query('com.atproto.repo.listMissingBlobs', { label: 'listMissingBlobs after the copy', auth, query: { limit: 100 } }))
  to.check(missing.body.blobs?.length === 0, `listMissingBlobs still lists ${missing.body.blobs?.length} blobs.`)

  const prefs = from.ok(await from.query('app.bsky.actor.getPreferences', { auth: oldAuth }))
  to.ok(await to.procedure('app.bsky.actor.putPreferences', { auth, body: { preferences: prefs.body.preferences } }))

  const mark = await from.mailMark(old.email)
  from.ok(await from.procedure('com.atproto.identity.requestPlcOperationSignature', { auth: oldAuth }))
  const token = await from.mailCode(old.email, mark, /plc/i)
  const creds = to.ok(await to.query('com.atproto.identity.getRecommendedDidCredentials', { auth }))
  const userKey = (await Secp256k1Keypair.create()).did()
  const rotationKeys = [userKey, ...(creds.body.rotationKeys ?? [])]
  const signed = from.ok(await from.procedure('com.atproto.identity.signPlcOperation', { auth: oldAuth, body: { token, ...creds.body, rotationKeys }, ignore: ['operation.rotationKeys[0]'] }))
  to.ok(await to.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation: signed.body.operation }, ignore: ['operation.rotationKeys[0]'] }))
  const plc = await to.plcData(old.did)
  to.check(plc.rotationKeys?.[0] === userKey, "The PLC operation dropped the user's own rotation key or moved it out of first place.")

  to.ok(await to.procedure('com.atproto.server.activateAccount', { auth }))
  from.ok(await from.procedure('com.atproto.server.deactivateAccount', { auth: oldAuth, body: {} }))

  const status = to.ok(await to.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus after the move', auth }))
  const st = status.body
  to.check(st.activated === true && st.validDid === true, `After the move activated is ${st.activated}, validDid ${st.validDid}.`)
  to.check(st.importedBlobs === st.expectedBlobs && st.expectedBlobs === 1, `importedBlobs ${st.importedBlobs}, expectedBlobs ${st.expectedBlobs}.`)
  const moved = to.ok(await to.query('app.bsky.actor.getPreferences', { label: 'getPreferences after the move', auth }))
  to.check(JSON.stringify(moved.body.preferences) === JSON.stringify(PREFS), 'The preferences did not move.')

  // The imported commit is still the one the old key signed. The next write is signed with the key the PLC now names.
  const fresh = { ...old, accessJwt: auth.bearer }
  to.ok(await note(to, fresh, 'm3', false))
  const exported = to.ok(await to.query('com.atproto.sync.getRepo', { label: 'getRepo after the move', query: { did: old.did } }))
  const verified = await verifyRepo(exported.bytes, old.did, await to.signingKey(old.did))
  if (!verified.ok) return to.check(false, `The repo does not verify against the DID's new key after a write: ${verified.error}`)
  const records = verified.records.filter((r) => !r.startsWith('app.bsky.actor.profile')).join(', ')
  to.check(records === [`${NOTE}/m1`, `${NOTE}/m2`, `${NOTE}/m3`].join(', '), `The moved repo holds ${records}.`)

  const source = from.ok(await from.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus on the old PDS', query: { did: old.did } }))
  from.check(source.body.active === false, `The old PDS still has the repo active (${source.body.active}).`)
}

export default suite('migration.account', [
  happy('an account moves in from another PDS', (t) => migrate(t.partner, t, 'movein'), needs),

  happy('an account moves out to another PDS', (t) => migrate(t, t.partner, 'moveout'), needs),

  happy(
    'an interrupted move resumes and catches the repo up',
    async (t) => {
      const from = t.partner
      const old = await seeded(from, 'resume')
      const { auth, password, service } = await create(from, t, old, 'resume')
      const repo = from.ok(await from.query('com.atproto.sync.getRepo', { query: { did: old.did } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { auth, bytes: { data: repo.bytes!, type: CAR } }))
      // The move stops here. The account keeps posting on the old PDS before it is run again.
      from.ok(await note(from, old, 'm3'))

      const found = await t.query('com.atproto.repo.describeRepo', { label: 'describeRepo on the rerun', query: { repo: old.did } })
      t.check(found.status === 200 || ['RepoDeactivated', 'RepoTakendown', 'RepoSuspended'].includes(found.body?.error), `describeRepo answers ${found.status} ${found.body?.error ?? ''} for the half-moved account.`)
      const token = from.ok(await from.query('com.atproto.server.getServiceAuth', { label: 'getServiceAuth on the rerun', auth: { bearer: old.accessJwt }, query: { aud: service, lxm: 'com.atproto.server.createAccount' } }))
      // The reference refuses it. MOOver goes on either way, so the comparison flags a difference and the rerun continues.
      await t.procedure('com.atproto.server.createAccount', { label: 'createAccount again on the rerun', auth: { bearer: token.body.token }, body: { did: old.did, handle: t.handle('resume'), email: old.email, password } })
      const session = t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession on the rerun', body: { identifier: old.did, password } }))
      const rerun = { bearer: session.body.accessJwt as string }

      const status = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus on the rerun', auth: rerun }))
      const since = status.body.repoRev
      t.check(typeof since === 'string', 'checkAccountStatus gives no repoRev for the imported repo.')
      const diff = from.ok(await from.query('com.atproto.sync.getRepo', { label: 'getRepo since the new PDS revision', query: { did: old.did, since } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { label: 'importRepo of the diff', auth: rerun, bytes: { data: diff.bytes!, type: CAR } }))

      const after = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus after the catch-up', auth: rerun }))
      const source = from.ok(await from.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus on the old PDS', auth: { bearer: old.accessJwt } }))
      t.check(after.body.indexedRecords === source.body.indexedRecords, `The new PDS has ${after.body.indexedRecords} records, the old one ${source.body.indexedRecords}.`)
    },
    needs,
  ),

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
      t.fails(await t.procedure('com.atproto.repo.importRepo', { auth: { bearer: s.accessJwt }, bytes: { data: repo.bytes!, type: CAR } }), 400)
    },
    { ...needs, quirk: "The reference PDS accepts a CAR whose commit is another account's, signed by another key." },
  ),
])
