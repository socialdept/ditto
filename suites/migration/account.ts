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
import { framesFor } from '../../src/firehose.ts'
import { verifyRepo } from '../../src/verify.ts'

const needs = { needs: ['plc' as const, 'mail' as const, 'partner' as const] }
const stubs = { needs: ['stubs' as const] }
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

/**
 * Moves the account from one PDS to the other and checks the result on both and in the PLC directory. With withoutKem,
 * the PLC operation leaves out the new PDS's #atproto_kem key, as a tool that builds its own operation does.
 */
async function migrate(from: Context, to: Context, name: string, opts: { withoutKem?: boolean } = {}) {
  const old = await seeded(from, name)
  const oldAuth = { bearer: old.accessJwt }
  const { auth, password } = await create(from, to, old, name)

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
  const verificationMethods = opts.withoutKem ? { atproto: creds.body.verificationMethods?.atproto } : creds.body.verificationMethods
  const signed = from.ok(await from.procedure('com.atproto.identity.signPlcOperation', { auth: oldAuth, body: { token, ...creds.body, verificationMethods, rotationKeys }, ignore: ['operation.rotationKeys[0]'] }))
  to.ok(await to.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation: signed.body.operation }, ignore: ['operation.rotationKeys[0]'] }))
  const plc = await to.plcData(old.did)
  to.check(plc.rotationKeys?.[0] === userKey, "The PLC operation dropped the user's own rotation key or moved it out of first place.")
  if (opts.withoutKem) to.check(plc.verificationMethods?.atproto_kem === undefined, `The PLC data names a KEM key before activation: ${plc.verificationMethods?.atproto_kem}.`)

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
  await verifyNotes(to, exported.bytes, old.did, ['m1', 'm2', 'm3'])

  const source = from.ok(await from.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus on the old PDS', query: { did: old.did } }))
  from.check(source.body.active === false, `The old PDS still has the repo active (${source.body.active}).`)
  return { old, moved: { ...old, password, accessJwt: auth.bearer } }
}

/** The repo verifies against the DID's current key in the PLC directory and holds exactly these notes. */
async function verifyNotes(t: Context, bytes: Uint8Array | undefined, did: string, rkeys: string[]) {
  const verified = await verifyRepo(bytes, did, await t.signingKey(did))
  if (!verified.ok) return t.check(false, `The repo does not verify against the DID's current key: ${verified.error}`)
  const records = verified.records.filter((r) => !r.startsWith('app.bsky.actor.profile')).join(', ')
  t.check(records === rkeys.map((k) => `${NOTE}/${k}`).join(', '), `The repo holds ${records}.`)
}

/** Signs and submits a PLC operation from an account's own PDS with these rotation keys, the way MOOver adds a key. */
async function rotate(t: Context, s: Session, keys: (pdsKeys: string[]) => string[]) {
  const auth = { bearer: s.accessJwt }
  const creds = t.ok(await t.query('com.atproto.identity.getRecommendedDidCredentials', { auth }))
  const mark = await t.mailMark(s.email)
  t.ok(await t.procedure('com.atproto.identity.requestPlcOperationSignature', { auth }))
  const token = await t.mailCode(s.email, mark, /plc/i)
  const rotationKeys = keys(creds.body.rotationKeys ?? [])
  // Only the token and the keys, as MOOver's rotation key page sends: the PDS carries the rest forward.
  const signed = t.ok(await t.procedure('com.atproto.identity.signPlcOperation', { auth, body: { token, rotationKeys }, ignore: ['operation.rotationKeys'] }))
  return { operation: signed.body.operation, auth }
}

export default suite('migration.account', [
  happy('an account moves in from another PDS', async (t) => {
    await migrate(t.partner, t, 'movein')
  }, needs),

  happy(
    'an account that moves in without its KEM key gets it published once activated',
    async (t) => {
      const { moved } = await migrate(t.partner, t, 'nokem', { withoutKem: true })
      // Before its start (a random time within a window, a day by default) the publisher publishes nothing.
      const health = await t.http('GET', '/xrpc/_health', { quiet: true })
      const publisher = health.body?.spacesMigration?.publisher
      if (!['idle', 'running', 'backoff'].includes(publisher)) t.skip(`The spaces migration publisher is ${publisher ?? 'not reported'}, so it publishes nothing yet.`)
      const creds = t.ok(await t.query('com.atproto.identity.getRecommendedDidCredentials', { label: 'getRecommendedDidCredentials after the move', auth: { bearer: moved.accessJwt } }))
      const want = creds.body.verificationMethods?.atproto_kem
      t.check(!!want, 'getRecommendedDidCredentials names no atproto_kem key.')
      // An idle publisher looks for work once a minute.
      const deadline = Date.now() + 90_000
      let got: string | undefined
      while (Date.now() < deadline && !(got = (await t.plcData(moved.did)).verificationMethods?.atproto_kem)) await Bun.sleep(1000)
      t.check(got === want, got ? `The PLC data names ${got}, the PDS recommends ${want}.` : 'The KEM key was not published within 90 s.')
    },
    needs,
  ),

  happy('an account moves out to another PDS', async (t) => {
    await migrate(t, t.partner, 'moveout')
  }, needs),

  sad(
    'a second createAccount for the moving DID leaves the imported repo alone',
    async (t) => {
      // A rerun of a move calls createAccount again. Answering it by making a fresh repo would throw away what
      // importRepo already brought over, so the PDS refuses it.
      const from = t.partner
      const old = await seeded(from, 'again')
      const { auth, password, service } = await create(from, t, old, 'again')
      const repo = from.ok(await from.query('com.atproto.sync.getRepo', { query: { did: old.did } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { auth, bytes: { data: repo.bytes!, type: CAR } }))
      const before = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus after the import', auth }))
      const token = from.ok(await from.query('com.atproto.server.getServiceAuth', { label: 'getServiceAuth for the second createAccount', auth: { bearer: old.accessJwt }, query: { aud: service, lxm: 'com.atproto.server.createAccount' } }))
      t.fails(await t.procedure('com.atproto.server.createAccount', { label: 'createAccount again', auth: { bearer: token.body.token }, body: { did: old.did, handle: t.handle('again'), email: old.email, password } }), 400)
      const after = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus after the second createAccount', auth }))
      t.check(after.body.repoRev === before.body.repoRev && after.body.indexedRecords === before.body.indexedRecords, `The repo went from rev ${before.body.repoRev} with ${before.body.indexedRecords} records to rev ${after.body.repoRev} with ${after.body.indexedRecords}.`)
    },
    needs,
  ),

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

  happy(
    'an account moves back to a PDS it left',
    async (t) => {
      // Out to the partner, which writes m3, then back. The account is still on this PDS, deactivated, so the way back
      // signs in with the old password and catches the repo up with a diff, as MOOver does on a move back.
      const { old, moved } = await migrate(t, t.partner, 'moveback')
      const from = t.partner
      const found = await t.query('com.atproto.repo.describeRepo', { label: 'describeRepo on the way back', query: { repo: old.did } })
      t.check(found.status === 200 || found.body?.error === 'RepoDeactivated', `describeRepo answers ${found.status} ${found.body?.error ?? ''} for the account that left.`)
      const session = t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the old password', body: { identifier: old.did, password: old.password } }))
      const auth = { bearer: session.body.accessJwt as string }
      const status = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus on the way back', auth }))
      const diff = from.ok(await from.query('com.atproto.sync.getRepo', { label: 'getRepo since this PDS revision', query: { did: old.did, since: status.body.repoRev } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { label: 'importRepo of the diff', auth, bytes: { data: diff.bytes!, type: CAR } }))
      const missing = t.ok(await t.query('com.atproto.repo.listMissingBlobs', { label: 'listMissingBlobs on the way back', auth, query: { limit: 100 } }))
      t.check(missing.body.blobs?.length === 0, `listMissingBlobs lists ${missing.body.blobs?.length} blobs the account already had here.`)

      const mark = await from.mailMark(old.email)
      from.ok(await from.procedure('com.atproto.identity.requestPlcOperationSignature', { auth: { bearer: moved.accessJwt } }))
      const token = await from.mailCode(old.email, mark, /plc/i)
      const creds = t.ok(await t.query('com.atproto.identity.getRecommendedDidCredentials', { auth }))
      const signed = from.ok(await from.procedure('com.atproto.identity.signPlcOperation', { auth: { bearer: moved.accessJwt }, body: { token, ...creds.body } }))
      t.ok(await t.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation: signed.body.operation } }))
      t.ok(await t.procedure('com.atproto.server.activateAccount', { auth }))
      from.ok(await from.procedure('com.atproto.server.deactivateAccount', { auth: { bearer: moved.accessJwt }, body: {} }))

      t.ok(await note(t, { ...old, accessJwt: auth.bearer }, 'm4', false))
      const repo = t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo after the move back', query: { did: old.did } }))
      await verifyNotes(t, repo.bytes, old.did, ['m1', 'm2', 'm3', 'm4'])
    },
    needs,
  ),

  sad(
    'a half-moved account refuses a wrong password',
    async (t) => {
      const old = await seeded(t.partner, 'halfpw')
      await create(t.partner, t, old, 'halfpw')
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession with a wrong password', body: { identifier: old.did, password: 'totally-wrong' } }), 401)
    },
    needs,
  ),

  happy(
    'listMissingBlobs pages through every missing blob',
    async (t) => {
      const from = t.partner
      const s = await from.createAccount('pages')
      const auth = { bearer: s.accessJwt }
      const blobs = []
      for (const [i, label] of ['avatar', 'banner'].entries()) {
        // Two different images: the same bytes would be one blob.
        const data = Uint8Array.from([...PNG, i])
        blobs.push(from.ok(await from.procedure('com.atproto.repo.uploadBlob', { label: `upload ${label}`, setup: true, auth, bytes: { data, type: 'image/png' } })).body.blob)
      }
      from.ok(await from.procedure('com.atproto.repo.putRecord', { label: 'write profile', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: blobs[0], banner: blobs[1] } } }))
      const { auth: newAuth } = await create(from, t, s, 'pages')
      const repo = from.ok(await from.query('com.atproto.sync.getRepo', { query: { did: s.did } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { auth: newAuth, bytes: { data: repo.bytes!, type: CAR } }))
      const first = t.ok(await t.query('com.atproto.repo.listMissingBlobs', { label: 'listMissingBlobs page 1', auth: newAuth, query: { limit: 1 } }))
      t.check(first.body.blobs?.length === 1 && typeof first.body.cursor === 'string', `The first page has ${first.body.blobs?.length} blobs and cursor ${first.body.cursor}.`)
      const second = t.ok(await t.query('com.atproto.repo.listMissingBlobs', { label: 'listMissingBlobs page 2', auth: newAuth, query: { limit: 1, cursor: first.body.cursor } }))
      const cids = new Set([...first.body.blobs, ...(second.body.blobs ?? [])].map((b: { cid: string }) => b.cid))
      t.check(cids.size === 2, `The two pages list ${cids.size} different blobs, the repo has 2.`)
    },
    needs,
  ),

  sad(
    'a moving account cannot write before it is activated',
    async (t) => {
      // The records come over through importRepo, which stays open. A write made on the new PDS before the move is
      // finished would put the two repos out of step, so the reference refuses it.
      const old = await seeded(t.partner, 'early')
      const { auth } = await create(t.partner, t, old, 'early')
      t.fails(await t.procedure('com.atproto.repo.createRecord', { label: 'write before activating', auth, body: { repo: old.did, collection: NOTE, rkey: 'early', record: { $type: NOTE, body: 'early' } } }), 401, 'AccountDeactivated')
      const repo = t.partner.ok(await t.partner.query('com.atproto.sync.getRepo', { query: { did: old.did } }))
      t.ok(await t.procedure('com.atproto.repo.importRepo', { label: 'importRepo after the refused write', auth, bytes: { data: repo.bytes!, type: CAR } }))
    },
    needs,
  ),

  sad(
    'the PDS an account moved out of refuses its writes',
    async (t) => {
      const { old } = await migrate(t, t.partner, 'left')
      t.fails(await t.procedure('com.atproto.repo.createRecord', { label: 'write on the old PDS', auth: { bearer: old.accessJwt }, body: { repo: old.did, collection: NOTE, rkey: 'late', record: { $type: NOTE, body: 'late' } } }), 401, 'AccountDeactivated')
    },
    needs,
  ),

  happy(
    'the firehose shows a moved-in account only once it is activated',
    async (t) => {
      const sub = await t.subscribe()
      const { old } = await migrate(t.partner, t, 'fhmove')
      await sub.waitFor((fs) => framesFor(fs, [old.did]).some((f) => f.t === '#commit'))
      const mine = framesFor(sub.frames, [old.did])
      await t.recordFrames('event', mine)
      const active = mine.findIndex((f) => f.t === '#account' && f.body.active === true)
      t.check(active >= 0, 'No #account event says the account is active after activateAccount.')
      const early = mine.slice(0, Math.max(active, 0)).filter((f) => f.t === '#commit' || f.t === '#sync')
      t.check(early.length === 0, `The firehose sent ${early.map((f) => f.t).join(', ')} for the account before it was activated.`)
      t.check(mine.some((f) => f.t === '#commit'), 'The write after the move sent no #commit.')
    },
    needs,
  ),

  happy(
    'deleting the account left on the old PDS leaves the moved account alone',
    async (t) => {
      // MOOver suggests deleting the old account once the move is done. The DID now belongs to the new PDS, so the old
      // one must not touch the PLC directory when it deletes its copy.
      const { old, moved } = await migrate(t, t.partner, 'cleanup')
      const before = await t.plcData(old.did)
      const auth = { bearer: old.accessJwt }
      const mark = await t.mailMark(old.email)
      t.ok(await t.procedure('com.atproto.server.requestAccountDelete', { label: 'requestAccountDelete on the old PDS', auth }))
      const token = await t.mailCode(old.email, mark, /delet/i)
      t.ok(await t.procedure('com.atproto.server.deleteAccount', { label: 'deleteAccount on the old PDS', body: { did: old.did, password: old.password, token } }))
      const after = await t.plcData(old.did)
      t.check(JSON.stringify(after) === JSON.stringify(before), 'Deleting the old account changed the DID in the PLC directory.')
      const status = t.partner.ok(await t.partner.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus on the new PDS', query: { did: old.did } }))
      t.partner.check(status.body.active === true, `The new PDS has the repo active ${status.body.active} after the old account was deleted.`)
      t.partner.ok(await note(t.partner, moved, 'm4', false))
    },
    needs,
  ),

  happy(
    'a deactivated account still serves its blobs to its owner',
    async (t) => {
      // MOOver's missing-blobs page signs in to the old, turned-off account to copy what the move left behind.
      const s = await t.createAccount('offblobs')
      const auth = { bearer: s.accessJwt }
      const blob = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { label: 'upload avatar', setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
      t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'write profile', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: blob.body.blob } } }))
      t.ok(await t.procedure('com.atproto.server.deactivateAccount', { auth, body: {} }))
      const cid = blob.body.blob.ref.$link
      const anon = await t.query('com.atproto.sync.getBlob', { label: 'getBlob without auth', query: { did: s.did, cid } })
      t.check(anon.status >= 400, `getBlob serves a deactivated account's blob to anyone (${anon.status}).`)
      t.ok(await t.query('com.atproto.sync.getBlob', { label: 'getBlob as the owner', auth, query: { did: s.did, cid } }))
      t.ok(await t.query('com.atproto.sync.listBlobs', { label: 'listBlobs as the owner', auth, query: { did: s.did } }))
    },
  ),

  sad(
    'describeRepo of a taken-down repo answers RepoTakendown',
    async (t) => {
      // MOOver counts a deactivated, taken-down or suspended repo as one that already exists on the new PDS.
      const s = await t.createAccount('takendown')
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { label: 'take down', setup: true, auth: t.admin(), body: { subject: { $type: 'com.atproto.admin.defs#repoRef', did: s.did }, takedown: { applied: true, ref: 'ditto' } } }))
      t.fails(await t.query('com.atproto.repo.describeRepo', { query: { repo: s.did } }), 400, 'RepoTakendown')
    },
    { needs: ['admin'] },
  ),

  happy(
    'signPlcOperation with new rotation keys carries the rest forward',
    async (t) => {
      const s = await t.createAccount('addkey')
      const before = await t.plcData(s.did)
      const userKey = (await Secp256k1Keypair.create()).did()
      const { operation, auth } = await rotate(t, s, (pdsKeys) => [userKey, ...pdsKeys])
      t.check(operation?.rotationKeys?.[0] === userKey, 'The signed operation does not put the new key first.')
      t.check(JSON.stringify(operation?.alsoKnownAs) === JSON.stringify(before.alsoKnownAs), 'The signed operation changed alsoKnownAs.')
      t.check(JSON.stringify(operation?.verificationMethods) === JSON.stringify(before.verificationMethods), 'The signed operation changed the verification methods.')
      t.check(JSON.stringify(operation?.services) === JSON.stringify(before.services), 'The signed operation changed the services.')
      const log = (await (await fetch(`${t.target.plc}/${s.did}/log/audit`)).json()) as { cid: string }[]
      t.check(operation?.prev === log.at(-1)?.cid, 'The signed operation does not follow the last one in the PLC log.')
      t.ok(await t.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation }, ignore: ['operation.rotationKeys'] }))
      t.check((await t.plcData(s.did)).rotationKeys?.[0] === userKey, 'The PLC directory does not have the new key first.')
    },
    { needs: ['plc', 'mail'] },
  ),

  sad(
    "submitPlcOperation refuses an operation without the PDS's rotation key",
    async (t) => {
      const s = await t.createAccount('dropkey')
      const userKey = (await Secp256k1Keypair.create()).did()
      const { operation, auth } = await rotate(t, s, () => [userKey])
      t.fails(await t.procedure('com.atproto.identity.submitPlcOperation', { auth, body: { operation }, ignore: ['operation.rotationKeys'] }), 400)
      t.check((await t.plcData(s.did)).rotationKeys?.includes(userKey) !== true, 'The PLC directory took the operation anyway.')
    },
    { needs: ['plc', 'mail'] },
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

  // The same createAccount checks for a DID whose key ditto holds, signing the token itself as a self-hosted DID or a
  // PDS that is not the reference would.

  happy(
    "createAccount with an existing DID takes a token signed by the DID's key, and leaves the account deactivated",
    async (t) => {
      const did = await t.stub()
      const server = t.ok(await t.query('com.atproto.server.describeServer'))
      const token = await did.serviceAuth(server.body.did, 'com.atproto.server.createAccount')
      const res = t.ok(await t.procedure('com.atproto.server.createAccount', { auth: { bearer: token }, body: { did: did.did, handle: t.handle('ownkey'), email: t.email('ownkey'), password: t.password('ownkey') } }))
      t.check(res.body?.did === did.did, `createAccount made ${res.body?.did}, not ${did.did}.`)
      const status = t.ok(await t.query('com.atproto.server.checkAccountStatus', { auth: { bearer: res.body.accessJwt } }))
      t.check(status.body?.activated === false, 'The account moving in is already active.')
    },
    stubs,
  ),

  sad(
    "createAccount with an existing DID refuses a token signed by another key",
    async (t) => {
      const did = await t.stub()
      const impostor = await t.stub()
      const server = t.ok(await t.query('com.atproto.server.describeServer'))
      const token = await did.serviceAuth(server.body.did, 'com.atproto.server.createAccount', { signingKey: impostor.signingKey })
      t.fails(await t.procedure('com.atproto.server.createAccount', { auth: { bearer: token }, body: { did: did.did, handle: t.handle('forgedkey'), email: t.email('forgedkey'), password: t.password('forgedkey') } }), 401, 'BadJwtSignature')
    },
    stubs,
  ),

  sad(
    "createAccount with an existing DID refuses a token for another method, signed by the DID's key",
    async (t) => {
      const did = await t.stub()
      const server = t.ok(await t.query('com.atproto.server.describeServer'))
      const token = await did.serviceAuth(server.body.did, 'com.atproto.repo.createRecord')
      const res = await t.procedure('com.atproto.server.createAccount', { auth: { bearer: token }, body: { did: did.did, handle: t.handle('ownlxm'), email: t.email('ownlxm'), password: t.password('ownlxm') } })
      t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
    },
    stubs,
  ),

  sad(
    "createAccount with an existing DID refuses a token for another service, signed by the DID's key",
    async (t) => {
      const did = await t.stub()
      const token = await did.serviceAuth('did:web:elsewhere.ditto.test', 'com.atproto.server.createAccount')
      const res = await t.procedure('com.atproto.server.createAccount', { auth: { bearer: token }, body: { did: did.did, handle: t.handle('ownaud'), email: t.email('ownaud'), password: t.password('ownaud') } })
      t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
    },
    stubs,
  ),

  sad(
    "importRepo refuses another account's repo",
    async (t) => {
      const other = await t.partner.createAccount('otherrepo')
      const s = await t.createAccount('importer')
      const repo = t.partner.ok(await t.partner.query('com.atproto.sync.getRepo', { query: { did: other.did } }))
      t.fails(await t.procedure('com.atproto.repo.importRepo', { auth: { bearer: s.accessJwt }, bytes: { data: repo.bytes!, type: CAR } }), 400)
    },
    needs,
  ),
])
