import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { parseCid } from '@atproto/lex-data'
import { jsonToLex, lexToJson } from '@atproto/lexicon'
import { COMMIT_MAC_PROFILE, createSpaceCredential, LtHash, RECORD_MAC_PROFILE, RepoCommit, spaceHostAud, verifyCommit, verifyRecord, verifyRepoStarFull } from '@atproto/space'
import { macRequest, SpaceCredential } from '../../src/space-credential.ts'
import { happy, sad, suite, type Context, type Stub } from '../../src/scenario.ts'

// Reading a space as a syncer (the 0.4.600 beta): space credentials presented with RFC 9421 signatures, MACs over
// commits and records, and the writer set the space's PDS keeps and publishes through listWriters.

const SPACE_TYPE = 'com.example.ditto.group'
const NOTE = 'com.example.ditto.note'
const OTHER = 'com.example.ditto.other'

type Session = { did: string; accessJwt: string }
type Did = `did:${string}:${string}`
const auth = (s: Session) => ({ bearer: s.accessJwt })
const plc = { needs: ['plc' as const] }
const stubs = { needs: ['stubs' as const] }
const plcAndStubs = { needs: ['plc' as const, 'stubs' as const] }

const UPDATE = 'com.atproto.space.notifySpaceUpdate'
const CONFIRM = 'com.atproto.space.confirmRegistration'
const REPO_WRITE = 'com.atproto.space.defs#repoWrite'
const REPO_REMOVED = 'com.atproto.space.defs#repoRemoved'

/** A TID for a moment `offsetMs` from now, the form a repo revision takes. */
function tidAt(offsetMs = 0): string {
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz'
  let n = (BigInt(Date.now() + offsetMs) * 1000n) << 10n
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = alphabet[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
}

/** Follows each cursor to the last page, at most 20 pages. */
async function pageAll(fetchPage: (cursor?: string) => Promise<any>): Promise<any[]> {
  const pages: any[] = []
  let cursor: string | undefined
  do {
    const page = await fetchPage(cursor)
    pages.push(page)
    cursor = page?.cursor
  } while (cursor && pages.length < 20)
  return pages
}

/** Applies listRepoOps entries to a syncer's copy of a repo. */
const replay = (ops: { collection: string; rkey: string; cid?: string; prev?: string }[], into = new RepoCommit()) =>
  into.applyOps(ops.map((op) => ({ collection: op.collection as never, rkey: op.rkey as never, cid: op.cid ? parseCid(op.cid) : null, prev: op.prev ? parseCid(op.prev) : null })))


async function createSpace(t: Context, authority: Session, members: { did: string }[] = [], label = 'createSpace'): Promise<string> {
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', { label, auth: auth(authority), body: { spaceType: SPACE_TYPE, policy: { $type: 'com.atproto.memberspace.policy' } } }))
  const space = res.body.space as string
  if (members.length) {
    t.ok(await t.procedure('com.atproto.memberspace.putMembers', { label: 'putMembers', auth: auth(authority), body: { space, members: members.map((m) => ({ did: m.did, read: true, write: true })) } }))
  }
  return space
}

async function write(t: Context, actor: Session, space: string, rkey: string, text = 'hello', label = `createRecord ${rkey}`) {
  t.ok(await t.procedure('com.atproto.space.createRecord', { label, auth: auth(actor), body: { space, repo: actor.did, collection: NOTE, rkey, record: { $type: NOTE, text } } }))
}

/** The authority, one member who writes and one who reads, and a space with a record from each writer. */
async function setup(t: Context, name: string) {
  const authority = await t.createAccount(`${name}a`)
  const writer = await t.createAccount(`${name}w`)
  const reader = await t.createAccount(`${name}r`)
  const space = await createSpace(t, authority, [writer, reader])
  await write(t, authority, space, 'fromauthority', 'authority')
  await write(t, writer, space, 'fromwriter', 'writer')
  return { authority, writer, reader, space }
}

const listRecords = (t: Context, space: string, repo: string, headers: Record<string, string>, label = 'listRecords with the credential') =>
  t.query('com.atproto.space.listRecords', { label, headers, query: { space, repo } })

const listWriters = (t: Context, space: string, headers: Record<string, string>, query: Record<string, string> = {}, label = 'listWriters') =>
  t.query('com.atproto.space.listWriters', { label, headers, query: { space, ...query } })

/** The account's #atproto_kem key from its PLC data, the key a MAC request is made for. */
async function kemKey(t: Context, did: string): Promise<string | undefined> {
  const methods = (await t.plcData(did)).verificationMethods as Record<string, string> | undefined
  return methods?.atproto_kem
}

const entries = (body: any) => (body?.repos ?? []) as { $type?: string; repo: string; repoRev?: string; data?: unknown; spaceRev: string }[]

export default suite('space.sync', [
  happy('a space credential reads the records of the authority and of a member', async (t) => {
    const { authority, writer, reader, space } = await setup(t, 'syrd')
    const cred = await SpaceCredential.authorize(t, space, reader)
    for (const [who, repo] of [['authority', authority], ['writer', writer]] as const) {
      const res = t.ok(await listRecords(t, space, repo.did, await cred!.headers(repo.did), `listRecords of the ${who}'s repo`))
      const texts = (res.body?.records ?? []).map((r: any) => r.value?.text)
      t.check(texts.length === 1 && texts[0] === who, `The ${who}'s repo listed ${JSON.stringify(texts)}.`)
    }
  }),

  happy(
    "a credential from a space authority on another server reads a writer's repo here",
    async (t) => {
      // The authority is a stub DID, the way a space hosted by an app's own PDS looks to a writer's PDS. It signs the
      // credential with its #atproto key, and the syncer reads the writer's records here with it.
      const authority = await t.stub()
      const writer = await t.createAccount('syforeign')
      const space = `at:space/${authority.did}/${SPACE_TYPE}/self`
      // Whether a writer may write to a space hosted elsewhere is left to the comparison, and the reads below go either way.
      await t.procedure('com.atproto.space.createRecord', { label: 'createRecord in the space hosted elsewhere', auth: auth(writer), body: { space, repo: writer.did, collection: NOTE, rkey: 'one', record: { $type: NOTE, text: 'hello' } } })
      const key = await P256Keypair.create()
      const signer = await Secp256k1Keypair.import(authority.signingKey)
      const cred = new SpaceCredential(await createSpaceCredential({ iss: authority.did as Did, sub: space as never, keyId: key.did() as Did, keypair: signer }), key)
      t.ok(await listRecords(t, space, writer.did, await cred.headers(writer.did), "listRecords of the writer's repo with the authority's credential"))
      const kem = await kemKey(t, writer.did)
      t.check(!!kem, "The writer's PLC data has no atproto_kem key.")
      for (const nsid of ['com.atproto.space.listRepoOps', 'com.atproto.space.getLatestCommit']) {
        const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
        const headers = { ...(await cred.headers(writer.did)), 'accept-signature': mac.header }
        t.ok(await t.query(nsid, { label: `${nsid.split('.').pop()} of the writer's repo with the authority's credential`, headers, query: { space, repo: writer.did } }))
      }
    },
    plcAndStubs,
  ),

  happy('the credential scheme is accepted in any case', async (t) => {
    const { authority, reader, space } = await setup(t, 'sycase')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.ok(await listRecords(t, space, authority.did, await cred!.headers(authority.did, 'atproto-space-credential')))
  }),

  sad('a space credential sent as a bearer token is refused', async (t) => {
    const { authority, reader, space } = await setup(t, 'sybear')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.fails(await listRecords(t, space, authority.did, { authorization: `Bearer ${cred!.credential}` }), 400, 'InvalidToken')
  }),

  sad('a space credential without its signature is refused', async (t) => {
    const { authority, reader, space } = await setup(t, 'synosig')
    const cred = await SpaceCredential.authorize(t, space, reader)
    const { signature: _s, 'signature-input': _i, ...unsigned } = await cred!.headers(authority.did)
    t.fails(await listRecords(t, space, authority.did, unsigned), 401, 'BadSpaceSignature')
  }),

  sad('a signature made with a key the credential does not bind is refused', async (t) => {
    const { authority, reader, space } = await setup(t, 'sykey')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.fails(await listRecords(t, space, authority.did, await (await cred!.rebound()).headers(authority.did)), 401, 'BadSpaceSignature')
  }),

  sad('a repeated audience is refused', async (t) => {
    const { authority, reader, space } = await setup(t, 'syaudtw')
    const cred = await SpaceCredential.authorize(t, space, reader)
    const headers = await cred!.headers(authority.did)
    headers['atproto-space-audience'] = `${authority.did}, ${authority.did}`
    t.fails(await listRecords(t, space, authority.did, headers), 401, 'BadSpaceSignature')
  }),

  sad('a signature must name the repo read as its audience', async (t) => {
    const { authority, writer, reader, space } = await setup(t, 'syaudr')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.fails(await listRecords(t, space, authority.did, await cred!.headers(writer.did)), 401, 'BadSpaceAudience')
  }),

  sad('listWriters needs the space authority as the audience', async (t) => {
    const { reader, space } = await setup(t, 'syaudh')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.fails(await listWriters(t, space, await cred!.headers(reader.did)), 401, 'BadSpaceAudience')
  }),

  sad('a space credential is good for one space only', async (t) => {
    const { authority, reader, space } = await setup(t, 'syscope')
    const other = await createSpace(t, authority, [], 'createSpace other')
    await write(t, authority, other, 'inother')
    const cred = await SpaceCredential.authorize(t, space, reader)
    t.fails(await listRecords(t, other, authority.did, await cred!.headers(authority.did), 'listRecords of the other space'), 400, 'InvalidCredential')
  }),

  sad('a credential not signed by the authority\'s key is refused', async (t) => {
    const { authority, reader, space } = await setup(t, 'syforge')
    const cred = await SpaceCredential.authorize(t, space, reader)
    const forged = await createSpaceCredential({ iss: authority.did as Did, sub: space as never, keyId: cred!.key.did() as Did, keypair: await Secp256k1Keypair.create() })
    const presented = new SpaceCredential(forged, cred!.key)
    t.fails(await listRecords(t, space, authority.did, await presented.headers(authority.did)), 401, 'BadJwtSignature')
  }),

  happy('listWriters lists each repo that wrote at its latest commit, and not a member who only reads', async (t) => {
    const { authority, writer, reader, space } = await setup(t, 'sywset')
    const cred = await SpaceCredential.authorize(t, space, reader)
    const res = t.ok(await listWriters(t, space, await cred!.headers(authority.did)))
    const repos = entries(res.body)
    t.check(repos.map((r) => r.repo).sort().join() === [authority.did, writer.did].sort().join(), `listWriters listed ${JSON.stringify(repos.map((r) => r.repo))}.`)
    const commit = t.ok(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit of the writer', auth: auth(writer), query: { space, repo: writer.did } })).body?.commit
    const entry = repos.find((r) => r.repo === writer.did)
    const data = (v: unknown) => JSON.stringify(v)
    t.check(entry?.repoRev === commit?.rev && data(entry?.data) === data(commit?.data), `The writer is listed at ${entry?.repoRev} ${data(entry?.data)}, its latest commit is ${commit?.rev} ${data(commit?.data)}.`)
    t.check(repos.every((r) => typeof r.spaceRev === 'string'), 'An entry has no spaceRev.')
  }),

  happy('authorizeSpaceSync answers the space revision that listWriters ends at', async (t) => {
    const authority = await t.createAccount('syreva')
    const writer = await t.createAccount('syrevw')
    const space = await createSpace(t, authority, [writer])
    const before = await SpaceCredential.authorize(t, space, writer, 'authorizeSpaceSync before any write')
    t.check(before?.spaceRev === undefined, `A space with no writes answered spaceRev ${before?.spaceRev}.`)
    await write(t, writer, space, 'first')
    const cred = await SpaceCredential.authorize(t, space, authority, 'authorizeSpaceSync after a write')
    const listed = t.ok(await listWriters(t, space, await cred!.headers(authority.did)))
    t.check(typeof cred?.spaceRev === 'string' && cred.spaceRev === listed.body?.cursor, `authorizeSpaceSync answered ${cred?.spaceRev}, listWriters ended at ${listed.body?.cursor}.`)
  }),

  happy('removeWriter lists the repo as removed at a new revision, and its next write lists it again', async (t) => {
    const authority = await t.createAccount('syrma')
    const writer = await t.createAccount('syrmw')
    const space = await createSpace(t, authority, [writer])
    await write(t, writer, space, 'first')
    const cred = await SpaceCredential.authorize(t, space, authority)
    const headers = await cred!.headers(authority.did)
    const { cursor } = t.ok(await listWriters(t, space, headers)).body ?? {}
    t.ok(await t.procedure('com.atproto.space.removeWriter', { auth: auth(authority), body: { space, repo: writer.did } }))
    const after = t.ok(await listWriters(t, space, headers, cursor ? { cursor } : {}, 'listWriters from the cursor'))
    const removed = entries(after.body)
    t.check(
      removed.length === 1 && removed[0]?.$type === 'com.atproto.space.defs#repoRemoved' && removed[0]?.repo === writer.did && removed[0]?.spaceRev === after.body?.cursor,
      `After removeWriter, listWriters from the cursor listed ${JSON.stringify(removed)}.`,
    )
    await write(t, writer, space, 'second')
    const again = entries(t.ok(await listWriters(t, space, headers, {}, 'listWriters after the next write')).body)
    t.check(again.length === 1 && again[0]?.$type === 'com.atproto.space.defs#repoWrite' && again[0]?.repo === writer.did, `After the next write, listWriters listed ${JSON.stringify(again)}.`)
  }),

  sad('removeWriter is refused to anyone but the authority', async (t) => {
    const authority = await t.createAccount('syrmna')
    const writer = await t.createAccount('syrmnw')
    const space = await createSpace(t, authority, [writer])
    await write(t, writer, space, 'first')
    t.fails(await t.procedure('com.atproto.space.removeWriter', { auth: auth(writer), body: { space, repo: writer.did } }), 400, 'NotAuthorized')
  }),

  happy(
    'getLatestCommit gives the account its own commit, with a MAC only when asked',
    async (t) => {
      const authority = await t.createAccount('symaca')
      const space = await createSpace(t, authority)
      await write(t, authority, space, 'first')
      const query = { space, repo: authority.did }
      const unasked = t.ok(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit', auth: auth(authority), query }))
      t.check(!unasked.headers.signature, 'getLatestCommit signed a response nobody asked a MAC for.')
      t.check(/accept-signature/i.test(unasked.headers.vary ?? ''), `getLatestCommit answered Vary: ${unasked.headers.vary}.`)
      const kem = await kemKey(t, authority.did)
      t.check(!!kem, "The account's PLC data has no atproto_kem key.")
      const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
      const asked = t.ok(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit asking for a MAC', auth: auth(authority), query, headers: { 'accept-signature': mac.header } }))
      const exposed = asked.headers['access-control-expose-headers'] ?? ''
      t.check(/atproto-space-commit/i.test(exposed) && /signature-input/i.test(exposed), `The MAC headers are not exposed to browsers: ${exposed}.`)
      try {
        verifyCommit(jsonToLex(asked.body.commit) as never, { space, repo: authority.did, ...mac.encapsulation, headers: new Headers(asked.headers) } as never)
      } catch (err) {
        t.check(false, `The commit MAC did not verify: ${(err as Error).message}`)
      }
    },
    plc,
  ),

  sad(
    'getLatestCommit with a space credential needs a usable MAC request',
    async (t) => {
      const { writer, reader, space } = await setup(t, 'symacn')
      const cred = await SpaceCredential.authorize(t, space, reader)
      const query = { space, repo: writer.did }
      t.fails(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit asking for no MAC', headers: await cred!.headers(writer.did), query }), 400, 'InvalidSpaceMac')
      const headers = { ...(await cred!.headers(writer.did)), 'accept-signature': `sig=("atproto-space-commit");keyid="did:key:nope";tag="${COMMIT_MAC_PROFILE}"` }
      t.fails(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit with an unusable key', headers, query }), 400, 'InvalidSpaceMac')
    },
  ),

  happy(
    'getRecord gives a syncer the record with a MAC it can verify',
    async (t) => {
      const { writer, reader, space } = await setup(t, 'symacr')
      const cred = await SpaceCredential.authorize(t, space, reader)
      const kem = await kemKey(t, writer.did)
      t.check(!!kem, "The writer's PLC data has no atproto_kem key.")
      const mac = await macRequest(kem!, RECORD_MAC_PROFILE)
      const res = t.ok(
        await t.query('com.atproto.space.getRecord', {
          label: 'getRecord with the credential',
          headers: { ...(await cred!.headers(writer.did)), 'accept-signature': mac.header },
          query: { space, repo: writer.did, collection: NOTE, rkey: 'fromwriter' },
        }),
      )
      try {
        await verifyRecord(res.body, { uri: `${space}/${writer.did}/${NOTE}/fromwriter`, ...mac.encapsulation, headers: new Headers(res.headers) } as never)
      } catch (err) {
        t.check(false, `The record MAC did not verify: ${(err as Error).message}`)
      }
    },
    plc,
  ),

  // listRepoOps: the oplog a syncer replays.

  happy('listRepoOps pages through one revision\'s ops and resumes from a cursor mid-revision', async (t) => {
    const authority = await t.createAccount('syopsa')
    const space = await createSpace(t, authority)
    const writes = ['a', 'b', 'c', 'd', 'e'].map((rkey) => ({ $type: 'com.atproto.space.applyWrites#create', collection: NOTE, rkey, value: { $type: NOTE, text: rkey } }))
    t.ok(await t.procedure('com.atproto.space.applyWrites', { auth: auth(authority), body: { space, repo: authority.did, writes } }))
    const pages = await pageAll(async (cursor) => t.ok(await t.query('com.atproto.space.listRepoOps', { label: 'listRepoOps with a limit of 2', auth: auth(authority), query: { space, repo: authority.did, limit: '2', ...(cursor ? { cursor } : {}) } })).body)
    const got = pages.map((p) => (p?.ops ?? []).map((op: any) => op.rkey).join(''))
    t.check(got.join('|') === 'ab|cd|e', `listRepoOps paged as ${got.join('|')}.`)
  }),

  happy('listRepoOps takes since and a cursor together', async (t) => {
    const authority = await t.createAccount('syopss')
    const space = await createSpace(t, authority)
    await write(t, authority, space, 'synced')
    const since = t.ok(await t.query('com.atproto.space.getLatestCommit', { auth: auth(authority), query: { space, repo: authority.did } })).body?.commit?.rev
    for (const rkey of ['a', 'b', 'c']) await write(t, authority, space, rkey)
    const pages = await pageAll(async (cursor) => t.ok(await t.query('com.atproto.space.listRepoOps', { label: 'listRepoOps since the first write', auth: auth(authority), query: { space, repo: authority.did, since, limit: '1', ...(cursor ? { cursor } : {}) } })).body)
    const got = pages.flatMap((p) => (p?.ops ?? []).map((op: any) => op.rkey))
    t.check(got.join() === 'a,b,c', `listRepoOps since the first write listed ${got.join()}.`)
  }),

  happy(
    'a syncer replays listRepoOps page by page to a commit that each page carries with a MAC',
    async (t) => {
      const { writer, reader, space } = await setup(t, 'syreplay')
      t.ok(await t.procedure('com.atproto.space.putRecord', { label: 'putRecord two', auth: auth(writer), body: { space, repo: writer.did, collection: NOTE, rkey: 'two', record: { $type: NOTE, text: 'first' } } }))
      t.ok(await t.procedure('com.atproto.space.putRecord', { label: 'putRecord two again', auth: auth(writer), body: { space, repo: writer.did, collection: NOTE, rkey: 'two', record: { $type: NOTE, text: 'revised' } } }))
      t.ok(await t.procedure('com.atproto.space.deleteRecord', { auth: auth(writer), body: { space, repo: writer.did, collection: NOTE, rkey: 'fromwriter' } }))
      const cred = await SpaceCredential.authorize(t, space, reader)
      const kem = await kemKey(t, writer.did)
      t.check(!!kem, "The writer's PLC data has no atproto_kem key.")
      const local = new RepoCommit()
      let ops = 0
      let last: any
      await pageAll(async (cursor) => {
        const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
        const headers = { ...(await cred!.headers(writer.did)), 'accept-signature': mac.header }
        const res = t.ok(await t.query('com.atproto.space.listRepoOps', { label: 'listRepoOps with the credential', headers, query: { space, repo: writer.did, limit: '1', ...(cursor ? { cursor } : {}) } }))
        last = jsonToLex(res.body.commit)
        try {
          verifyCommit(last, { space, repo: writer.did, ...mac.encapsulation, headers: new Headers(res.headers) } as never)
        } catch (err) {
          t.check(false, `A page's commit MAC did not verify: ${(err as Error).message}`)
        }
        replay(res.body.ops, local)
        ops += res.body.ops.length
        return res.body
      })
      t.check(ops === 4, `The oplog held ${ops} ops, expected 4.`)
      t.check(local.matches(last), 'Replaying the oplog does not reach the commit listRepoOps answered.')
    },
    plc,
  ),

  happy('listRepoOps inlines only a record\'s current value, and none with excludeValues', async (t) => {
    const authority = await t.createAccount('syopsv')
    const space = await createSpace(t, authority)
    for (const text of ['first', 'second']) {
      t.ok(await t.procedure('com.atproto.space.putRecord', { label: `putRecord ${text}`, auth: auth(authority), body: { space, repo: authority.did, collection: NOTE, rkey: 'self', record: { $type: NOTE, text } } }))
    }
    const ops = t.ok(await t.query('com.atproto.space.listRepoOps', { auth: auth(authority), query: { space, repo: authority.did } })).body?.ops ?? []
    t.check(ops.length === 2 && ops[0].value === undefined && ops[1].value?.text === 'second', `listRepoOps listed ${JSON.stringify(ops.map((o: any) => o.value ?? null))}.`)
    const bare = t.ok(await t.query('com.atproto.space.listRepoOps', { label: 'listRepoOps with excludeValues', auth: auth(authority), query: { space, repo: authority.did, excludeValues: 'true' } })).body?.ops ?? []
    t.check(bare.length === 2 && bare.every((op: any) => op.value === undefined), 'listRepoOps with excludeValues still inlined a value.')
  }),

  sad('listRepoOps refuses a malformed cursor', async (t) => {
    const authority = await t.createAccount('syopsc')
    const space = await createSpace(t, authority)
    await write(t, authority, space, 'first')
    t.fails(await t.query('com.atproto.space.listRepoOps', { auth: auth(authority), query: { space, repo: authority.did, cursor: 'not-a-cursor' } }), 400, 'InvalidCursor')
  }),

  // Full-state recovery: listRecords and getRepo.

  happy(
    'a syncer rebuilds the latest commit from listRecords, and from a getRepo archive it verifies',
    async (t) => {
      const { writer, reader, space } = await setup(t, 'syfull')
      t.ok(await t.procedure('com.atproto.space.createRecord', { label: 'createRecord in another collection', auth: auth(writer), body: { space, repo: writer.did, collection: OTHER, rkey: 'two', record: { $type: OTHER, text: 'other' } } }))
      const cred = await SpaceCredential.authorize(t, space, reader)
      const kem = await kemKey(t, writer.did)
      t.check(!!kem, "The writer's PLC data has no atproto_kem key.")

      const commitMac = await macRequest(kem!, COMMIT_MAC_PROFILE)
      const latest = t.ok(await t.query('com.atproto.space.getLatestCommit', { label: 'getLatestCommit with the credential', headers: { ...(await cred!.headers(writer.did)), 'accept-signature': commitMac.header }, query: { space, repo: writer.did } }))
      const commit = jsonToLex(latest.body.commit) as any
      const records = (await pageAll(async (cursor) => t.ok(await t.query('com.atproto.space.listRecords', { label: 'listRecords with a limit of 1', headers: await cred!.headers(writer.did), query: { space, repo: writer.did, limit: '1', ...(cursor ? { cursor } : {}) } })).body)).flatMap((p) => p?.records ?? [])
      t.check(records.length === 2, `listRecords listed ${records.length} records, expected 2.`)
      const rebuilt = RepoCommit.fromRecords(records.map((r: any) => ({ collection: r.collection, rkey: r.rkey, cid: parseCid(r.cid) })))
      t.check(rebuilt.matches(commit), 'The records listRecords lists do not make up the latest commit.')

      const repoMac = await macRequest(kem!, COMMIT_MAC_PROFILE)
      const star = await t.query('com.atproto.space.getRepo', { label: 'getRepo with the credential', headers: { ...(await cred!.headers(writer.did)), 'accept-signature': repoMac.header }, query: { space, repo: writer.did } })
      t.ok(star)
      t.check(star.bytes instanceof Uint8Array, `getRepo answered ${star.contentType}, not an archive.`)
      try {
        const repo = await verifyRepoStarFull([star.bytes!], { space, repo: writer.did, ...repoMac.encapsulation, headers: new Headers(star.headers) } as never)
        t.check(repo.commit.rev === commit.rev, `The archive is at ${repo.commit.rev}, the latest commit at ${commit.rev}.`)
        const listed = repo.records.map((r: any) => `${r.collection}/${r.rkey}`)
        t.check(listed.length === 2 && listed.includes(`${OTHER}/two`) && listed.includes(`${NOTE}/fromwriter`), `The archive holds ${listed.join(', ')}.`)
      } catch (err) {
        t.check(false, `The getRepo archive did not verify: ${(err as Error).message}`)
      }
    },
    plc,
  ),

  happy(
    'a cleared repo lists no new ops, and getRepo answers it empty at the same revision',
    async (t) => {
      const { writer, reader, space } = await setup(t, 'syclear')
      const cred = await SpaceCredential.authorize(t, space, reader)
      const kem = await kemKey(t, writer.did)
      t.check(!!kem, "The writer's PLC data has no atproto_kem key.")
      const read = async (nsid: string, query: Record<string, string>, label: string) => {
        const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
        return { mac, res: await t.query(nsid, { label, headers: { ...(await cred!.headers(writer.did)), 'accept-signature': mac.header }, query: { space, repo: writer.did, ...query } }) }
      }
      const synced = t.ok((await read('com.atproto.space.listRepoOps', {}, 'listRepoOps before the clear')).res).body
      t.ok(await t.procedure('com.atproto.space.clearRecords', { auth: auth(writer), body: { space, repo: writer.did } }))
      const after = t.ok((await read('com.atproto.space.listRepoOps', { since: synced.commit.rev }, 'listRepoOps since, after the clear')).res).body
      t.check(after.ops.length === 0, `listRepoOps since the last sync listed ${after.ops.length} ops after a clear.`)
      t.check(after.commit.rev !== synced.commit.rev, 'The clear did not move the commit to a new revision.')
      const { mac, res } = await read('com.atproto.space.getRepo', {}, 'getRepo after the clear')
      t.ok(res)
      try {
        const repo = await verifyRepoStarFull([res.bytes!], { space, repo: writer.did, ...mac.encapsulation, headers: new Headers(res.headers) } as never)
        t.check(repo.commit.rev === after.commit.rev && repo.records.length === 0, `getRepo answered ${repo.records.length} records at ${repo.commit.rev}.`)
      } catch (err) {
        t.check(false, `The getRepo archive did not verify: ${(err as Error).message}`)
      }
    },
    plc,
  ),

  sad(
    'getLatestCommit, listRepoOps and getRepo answer RepoNotFound for a repo that never wrote',
    async (t) => {
      const authority = await t.createAccount('synorepo')
      const reader = await t.createAccount('synorepor')
      const space = await createSpace(t, authority, [reader])
      const cred = await SpaceCredential.authorize(t, space, reader)
      const kem = await kemKey(t, authority.did)
      t.check(!!kem, "The authority's PLC data has no atproto_kem key.")
      for (const nsid of ['com.atproto.space.getLatestCommit', 'com.atproto.space.listRepoOps', 'com.atproto.space.getRepo']) {
        const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
        t.fails(await t.query(nsid, { headers: { ...(await cred!.headers(authority.did)), 'accept-signature': mac.header }, query: { space, repo: authority.did } }), 400, 'RepoNotFound')
      }
    },
    plc,
  ),

  // Registrations: a syncer that asks to be told about each write.

  happy(
    'a notify registration is confirmed once, and each write is sent to it with its token',
    async (t) => {
      const { authority, reader, space, syncer } = await registered(t, 'syreg', 'first-token')
      const confirmed = await syncer.calls(CONFIRM)
      const c = confirmed[0]?.body as any
      t.check(confirmed.length === 1 && c?.space === space && c?.token === 'first-token' && typeof c?.challenge === 'string', `The syncer was asked to confirm ${JSON.stringify(confirmed.map((x) => x.body))}.`)
      await write(t, authority, space, 'forwarded')
      const updates = (await syncer.waitFor(UPDATE)).map((x) => x.body as any)
      t.check(updates.length === 1 && updates[0]?.space === space && updates[0]?.token === 'first-token' && updates[0]?.update?.$type === REPO_WRITE && updates[0]?.update?.repo === authority.did, `The syncer was sent ${JSON.stringify(updates)}.`)
      await SpaceCredential.authorize(t, space, reader, 'authorizeSpaceSync renewing the registration', { notify: { endpoint: syncer.url, token: 'first-token' } })
      t.check((await syncer.calls(CONFIRM)).length === 1, 'Renewing a registration with the same token asked for confirmation again.')
    },
    stubs,
  ),

  happy(
    'a registration with another token is a separate registration',
    async (t) => {
      const { authority, reader, space, syncer } = await registered(t, 'syregtwo', 'first-token')
      await SpaceCredential.authorize(t, space, reader, 'authorizeSpaceSync with a second token', { notify: { endpoint: syncer.url, token: 'second-token' } })
      await write(t, authority, space, 'forwarded')
      const tokens = (await syncer.waitFor(UPDATE, 2)).map((x) => (x.body as any)?.token).sort()
      t.check(tokens.join() === 'first-token,second-token', `The syncer was sent updates with tokens ${tokens.join()}.`)
    },
    stubs,
  ),

  sad(
    'authorizeSpaceSync is refused when the syncer does not echo the challenge',
    async (t) => {
      const authority = await t.createAccount('syregno')
      const reader = await t.createAccount('syregnor')
      const space = await createSpace(t, authority, [reader])
      const syncer = await t.stub()
      await syncer.respond(CONFIRM, { body: { challenge: 'not-the-one' } })
      const delegationToken = t.ok(await t.query('com.atproto.space.getDelegationToken', { auth: auth(reader), query: { space } })).body?.token
      const credentialKey = (await P256Keypair.create()).did()
      t.fails(await t.procedure('com.atproto.space.authorizeSpaceSync', { body: { space, credentialKey, delegationToken, notify: { endpoint: syncer.url, token: 'notify-token' } } }), 400, 'RegistrationNotConfirmed')
      await write(t, authority, space, 'unforwarded')
      const updates = await syncer.waitFor(UPDATE, 1, 2_000)
      t.check(updates.length === 0, `An unconfirmed registration was sent ${updates.length} updates.`)
    },
    stubs,
  ),

  happy(
    'deleteSpace sends each registration a deletion notice',
    async (t) => {
      const { authority, space, syncer } = await registered(t, 'syregdel')
      t.ok(await t.procedure('com.atproto.space.deleteSpace', { auth: auth(authority), body: { space } }))
      const types = (await syncer.waitFor(UPDATE)).map((x) => (x.body as any)?.update?.$type)
      t.check(types.length === 1 && types[0] === 'com.atproto.space.notifySpaceUpdate#spaceDeleted', `After deleteSpace the syncer was sent ${JSON.stringify(types)}.`)
    },
    stubs,
  ),

  happy(
    'forwarded writes chain by space revision, in the order listWriters lists them',
    async (t) => {
      const { authority, writer, space, syncer, cred } = await registered(t, 'sychain')
      await write(t, authority, space, 'one')
      await write(t, writer, space, 'two')
      await write(t, authority, space, 'three', 'again', 'createRecord three')
      const writes = (await syncer.waitFor(UPDATE, 3)).map((x) => (x.body as any)?.update).filter((u) => u?.$type === REPO_WRITE).sort((a, b) => (a.spaceRev < b.spaceRev ? -1 : 1))
      t.check(writes.length === 3, `The syncer was sent ${writes.length} writes, expected 3.`)
      t.check(writes[0]?.prevSpaceRev === undefined && writes[1]?.prevSpaceRev === writes[0]?.spaceRev && writes[2]?.prevSpaceRev === writes[1]?.spaceRev, `The writes chain as ${JSON.stringify(writes.map((w) => [w.prevSpaceRev ?? null, w.spaceRev]))}.`)
      const listed = entries(t.ok(await listWriters(t, space, await cred.headers(authority.did))).body).map((r) => r.spaceRev)
      const last = writes.slice(1).map((w) => w.spaceRev)
      t.check(listed.join() === last.join(), `listWriters lists revisions ${listed.join()}, the last write of each repo was at ${last.join()}.`)
    },
    stubs,
  ),

  happy(
    'removeWriter is forwarded in the same sequence as writes',
    async (t) => {
      const { authority, writer, space, syncer, cred } = await registered(t, 'syfwdrm')
      await write(t, writer, space, 'one')
      t.ok(await t.procedure('com.atproto.space.removeWriter', { auth: auth(authority), body: { space, repo: writer.did } }))
      const updates = (await syncer.waitFor(UPDATE, 2)).map((x) => (x.body as any)?.update)
      const written = updates.find((u) => u?.$type === REPO_WRITE)
      const removed = updates.find((u) => u?.$type === REPO_REMOVED)
      const { cursor } = t.ok(await listWriters(t, space, await cred.headers(authority.did))).body ?? {}
      t.check(updates.length === 2 && removed?.repo === writer.did && removed?.spaceRev === cursor && removed?.prevSpaceRev === written?.spaceRev, `The syncer was sent ${JSON.stringify(updates)}, listWriters ends at ${cursor}.`)
    },
    stubs,
  ),

  // notifyRepoUpdate: a writer's PDS telling the space's PDS about a new commit. Each case runs twice: with a token
  // the writer's PDS issues through getServiceAuth, and with one ditto signs as a stub DID with its #atproto key.

  ...both('happy', 'notifyRepoUpdate ignores a revision the space already has, or an older one', async (t, writerNamed) => {
    const authority = await t.createAccount('synotold')
    const writer = await writerNamed('synotoldw')
    const space = await createSpace(t, authority, [writer])
    const older = tidAt(-60_000)
    const current = tidAt()
    t.ok(await writer.notify(t, authority, { space, repoRev: current }, 'notifyRepoUpdate with the current revision'))
    const cred = await SpaceCredential.authorize(t, space, authority)
    const headers = await cred!.headers(authority.did)
    const before = JSON.stringify(entries(t.ok(await listWriters(t, space, headers, {}, 'listWriters before')).body))
    t.check(before.includes(writer.did), `listWriters does not list the writer: ${before}.`)
    for (const [label, repoRev] of [['the older revision', older], ['the current revision again', current]]) {
      t.ok(await writer.notify(t, authority, { space, repoRev, data: new Uint8Array(32) }, `notifyRepoUpdate with ${label}`))
    }
    const after = JSON.stringify(entries(t.ok(await listWriters(t, space, headers, {}, 'listWriters after')).body))
    t.check(after === before, `listWriters changed from ${before} to ${after}.`)
  }),

  ...both('happy', 'notifyRepoUpdate admits a non-member when writes are public, and allows a minute of clock skew', async (t, writerNamed) => {
    const authority = await t.createAccount('synotpub')
    const writer = await writerNamed('synotpubw')
    const space = t.ok(await t.procedure('com.atproto.space.createSpace', { auth: auth(authority), body: { spaceType: SPACE_TYPE, policy: { $type: 'com.atproto.memberspace.policy', publicWrite: true } } })).body.space as string
    t.ok(await writer.notify(t, authority, { space, repoRev: tidAt(60_000) }))
    const cred = await SpaceCredential.authorize(t, space, authority)
    const repos = entries(t.ok(await listWriters(t, space, await cred!.headers(authority.did))).body).map((r) => r.repo)
    t.check(repos.join() === writer.did, `listWriters listed ${repos.join()}.`)
  }),

  ...both('sad', 'notifyRepoUpdate refuses a revision too far in the future', async (t, writerNamed) => {
    const authority = await t.createAccount('synotfut')
    const writer = await writerNamed('synotfutw')
    const space = await createSpace(t, authority, [writer])
    t.fails(await writer.notify(t, authority, { space, repoRev: tidAt(10 * 60_000) }), 400, 'FutureRev')
  }),

  ...both('sad', 'notifyRepoUpdate refuses a token from another repo than the one named', async (t, writerNamed) => {
    const authority = await t.createAccount('synotspf')
    const writer = await writerNamed('synotspfw')
    const other = await t.createAccount('synotspfo')
    const space = await createSpace(t, authority, [writer, other])
    t.fails(await writer.notify(t, authority, { space, repo: other.did }), 403, 'Forbidden')
  }),

  ...both('sad', 'notifyRepoUpdate refuses a token addressed to another space host', async (t, writerNamed) => {
    const authority = await t.createAccount('synotaud')
    const writer = await writerNamed('synotaudw')
    const other = await t.createAccount('synotaudo')
    const space = await createSpace(t, authority, [writer])
    t.fails(await writer.notify(t, authority, { space }, 'notifyRepoUpdate', spaceHostAud(other.did as Did)), 403, 'Forbidden')
  }),

  ...both('sad', 'notifyRepoUpdate refuses a non-member and a member without write access', async (t, writerNamed) => {
    const authority = await t.createAccount('synotmem')
    const stranger = await writerNamed('synotmems')
    const reader = await writerNamed('synotmemr')
    const space = await createSpace(t, authority)
    t.ok(await t.procedure('com.atproto.memberspace.putMembers', { auth: auth(authority), body: { space, members: [{ did: reader.did, read: true, write: false }] } }))
    t.fails(await stranger.notify(t, authority, { space }, 'notifyRepoUpdate from a non-member'), 403, 'Forbidden')
    t.fails(await reader.notify(t, authority, { space }, 'notifyRepoUpdate from a member who may only read'), 403, 'Forbidden')
  }),

  ...both('sad', 'notifyRepoUpdate answers SpaceNotFound for a deleted space', async (t, writerNamed) => {
    const authority = await t.createAccount('synotdel')
    const writer = await writerNamed('synotdelw')
    const space = await createSpace(t, authority, [writer])
    t.ok(await t.procedure('com.atproto.space.deleteSpace', { auth: auth(authority), body: { space } }))
    t.fails(await writer.notify(t, authority, { space }), 400, 'SpaceNotFound')
  }),

  sad(
    "notifyRepoUpdate refuses a token not signed by the writer's key",
    async (t) => {
      const authority = await t.createAccount('synotsig')
      const writer = await t.stub()
      const impostor = await t.stub()
      const space = await createSpace(t, authority, [writer])
      const token = await writer.serviceAuth(spaceHostAud(authority.did as Did), NOTIFY, { signingKey: impostor.signingKey })
      t.fails(await sendUpdate(t, writer.did, token, { space }, 'notifyRepoUpdate with a forged token'), 401, 'BadJwtSignature')
    },
    stubs,
  ),
])

/** The setup accounts and space, with a stub syncer registered through the reader's credential. */
async function registered(t: Context, name: string, token = 'notify-token') {
  const base = await setupEmpty(t, name)
  const syncer: Stub = await t.stub()
  const cred = (await SpaceCredential.authorize(t, base.space, base.reader, 'authorizeSpaceSync with a notify registration', { notify: { endpoint: syncer.url, token } }))!
  return { ...base, syncer, cred }
}

/** Like setup, with no records written. */
async function setupEmpty(t: Context, name: string) {
  const authority = await t.createAccount(`${name}a`)
  const writer = await t.createAccount(`${name}w`)
  const reader = await t.createAccount(`${name}r`)
  const space = await createSpace(t, authority, [writer, reader])
  return { authority, writer, reader, space }
}

type Update = { space: string; repo?: string; repoRev?: string; data?: Uint8Array }

/** A repo that tells a space's PDS about its commits, by whichever way it gets a service token. */
type Writer = {
  did: string
  notify(t: Context, authority: Session, update: Update, label?: string, aud?: string): Promise<Awaited<ReturnType<Context['procedure']>>>
}

/** Sends notifyRepoUpdate to the space's PDS with `token`, for a writer's latest commit. */
function sendUpdate(t: Context, did: string, token: string | undefined, update: Update, label: string) {
  const body = lexToJson({ repo: did, repoRev: tidAt(), data: new LtHash().digest(), ...update } as never)
  return t.procedure('com.atproto.space.notifyRepoUpdate', { label, auth: { bearer: token ?? '' }, body })
}

const NOTIFY = 'com.atproto.space.notifyRepoUpdate'

/** An account, whose PDS issues its service tokens through getServiceAuth. */
async function accountWriter(t: Context, name: string): Promise<Writer> {
  const session = await t.createAccount(name)
  return {
    did: session.did,
    async notify(t, authority, update, label = 'notifyRepoUpdate', aud = spaceHostAud(authority.did as Did)) {
      const token = t.ok(await t.query('com.atproto.server.getServiceAuth', { label: `getServiceAuth for ${label}`, auth: auth(session), query: { aud, lxm: NOTIFY } })).body?.token
      return sendUpdate(t, session.did, token, update, label)
    },
  }
}

/** A stub DID, whose service tokens ditto signs with the DID's #atproto key. */
async function keyWriter(t: Context): Promise<Writer> {
  const stub = await t.stub()
  return {
    did: stub.did,
    async notify(t, authority, update, label = 'notifyRepoUpdate', aud = spaceHostAud(authority.did as Did)) {
      return sendUpdate(t, stub.did, await stub.serviceAuth(aud, NOTIFY), update, label)
    },
  }
}

/** One scenario per way a writer gets its service token. */
function both(kind: 'happy' | 'sad', title: string, run: (t: Context, writerNamed: (name: string) => Promise<Writer>) => Promise<void>) {
  const make = kind === 'happy' ? happy : sad
  return [
    make(`${title}, with a token from the writer's PDS`, (t) => run(t, (name) => accountWriter(t, name))),
    make(`${title}, with a token signed by the writer's key`, (t) => run(t, () => keyWriter(t)), stubs),
  ]
}
