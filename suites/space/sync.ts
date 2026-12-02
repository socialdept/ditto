import { Secp256k1Keypair } from '@atproto/crypto'
import { jsonToLex } from '@atproto/lexicon'
import { COMMIT_MAC_PROFILE, createSpaceCredential, RECORD_MAC_PROFILE, verifyCommit, verifyRecord } from '@atproto/space'
import { macRequest, SpaceCredential } from '../../src/space-credential.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

// Reading a space as a syncer (the 0.4.600 beta): space credentials presented with RFC 9421 signatures, MACs over
// commits and records, and the writer set the space's PDS keeps and publishes through listWriters.

const SPACE_TYPE = 'com.example.ditto.group'
const NOTE = 'com.example.ditto.note'

type Session = { did: string; accessJwt: string }
type Did = `did:${string}:${string}`
const auth = (s: Session) => ({ bearer: s.accessJwt })
const plc = { needs: ['plc' as const] }

async function createSpace(t: Context, authority: Session, members: Session[] = [], label = 'createSpace'): Promise<string> {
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
])
