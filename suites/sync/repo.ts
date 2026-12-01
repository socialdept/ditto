import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'
import { carBlocks, verifyRecordProof, verifyRepo } from '../../src/verify.ts'

const NOTE = 'com.example.ditto.note'
const UNKNOWN_DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const plc = { needs: ['plc' as const] }

async function withNotes(t: Context, name: string, rkeys: string[]): Promise<Session> {
  const s = await t.createAccount(name)
  for (const rkey of rkeys) {
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `create ${rkey}`, setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey, record: { $type: NOTE, body: rkey } } }))
  }
  return s
}

export default suite('sync.repo', [
  happy(
    'getRepo returns a CAR that verifies and holds every record',
    async (t) => {
      const s = await withNotes(t, 'export', ['n1', 'n2', 'n3'])
      const res = t.ok(await t.query('com.atproto.sync.getRepo', { query: { did: s.did } }))
      t.check(res.contentType === 'application/vnd.ipld.car', `Content type is ${res.contentType}.`)
      const verified = await verifyRepo(res.bytes, s.did, await t.signingKey(s.did))
      if (!verified.ok) return t.check(false, `The CAR does not verify: ${verified.error}`)
      const notes = verified.records.filter((r) => r.startsWith(NOTE))
      t.check(notes.join(',') === `${NOTE}/n1,${NOTE}/n2,${NOTE}/n3`, `The CAR holds ${notes.join(', ')}.`)
      const latest = t.ok(await t.query('com.atproto.sync.getLatestCommit', { query: { did: s.did } }))
      t.check(latest.body.rev === verified.rev, `The CAR's commit is ${verified.rev}, getLatestCommit says ${latest.body.rev}.`)
    },
    plc,
  ),

  happy(
    'getRepo of a new account verifies',
    async (t) => {
      const s = await t.createAccount('fresh')
      const res = t.ok(await t.query('com.atproto.sync.getRepo', { query: { did: s.did } }))
      const verified = await verifyRepo(res.bytes, s.did, await t.signingKey(s.did))
      t.check(verified.ok, `The CAR does not verify: ${!verified.ok && verified.error}`)
    },
    plc,
  ),

  happy('getRepo with since returns a CAR of the later commits', async (t) => {
    const s = await withNotes(t, 'since', ['s1'])
    const before = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit before', query: { did: s.did } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create s2', setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 's2', record: { $type: NOTE, body: 's2' } } }))
    const full = t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo in full', query: { did: s.did } }))
    const diff = t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo since', query: { did: s.did, since: before.body.rev } }))
    const [a, b] = [await carBlocks(full.bytes), await carBlocks(diff.bytes)]
    t.check(a && b, 'A response is not a CAR.')
    t.check(b!.cids.length < a!.cids.length, `The CAR since the last commit has ${b!.cids.length} blocks, the full one ${a!.cids.length}.`)
  }),

  happy('getRepo with since leaves out the commit it names', async (t) => {
    const s = await withNotes(t, 'sinceonly', ['o1'])
    const before = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit before', query: { did: s.did } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create o2', setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'o2', record: { $type: NOTE, body: 'o2' } } }))
    const after = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit after', query: { did: s.did } }))
    const diff = await carBlocks(t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo since the earlier commit', query: { did: s.did, since: before.body.rev } })).bytes)
    t.check(diff, 'The response is not a CAR.')
    t.check(diff!.cids.includes(after.body.cid), 'The CAR since the earlier commit does not hold the latest commit.')
    t.check(!diff!.cids.includes(before.body.cid), 'The CAR since the earlier commit holds that commit.')
    const none = await carBlocks(t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo since the latest commit', query: { did: s.did, since: after.body.rev } })).bytes)
    t.check(none && none.cids.length === 0, `The CAR since the latest commit has ${none?.cids.length} blocks.`)
  }),

  sad('getRepo of an unknown DID is RepoNotFound', async (t) => {
    t.fails(await t.query('com.atproto.sync.getRepo', { query: { did: UNKNOWN_DID } }), 400, 'RepoNotFound')
  }),

  sad('getRepo refuses a malformed DID', async (t) => {
    t.fails(await t.query('com.atproto.sync.getRepo', { query: { did: 'not-a-did' } }), 400)
  }),

  sad('getRepo refuses a call without a DID', async (t) => {
    t.fails(await t.query('com.atproto.sync.getRepo'), 400)
  }),

  happy('getLatestCommit moves forward with every write', async (t) => {
    const s = await t.createAccount('latest')
    const first = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit first', query: { did: s.did } }))
    const write = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { $type: NOTE, body: 'x' } } }))
    const second = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit second', query: { did: s.did } }))
    t.check(second.body.rev > first.body.rev, `The revision went from ${first.body.rev} to ${second.body.rev}.`)
    t.check(second.body.cid === write.body.commit.cid, 'getLatestCommit is not the commit the write returned.')
  }),

  sad('getLatestCommit of an unknown DID is RepoNotFound', async (t) => {
    t.fails(await t.query('com.atproto.sync.getLatestCommit', { query: { did: UNKNOWN_DID } }), 400, 'RepoNotFound')
  }),

  happy(
    'sync getRecord proves a record exists',
    async (t) => {
      const s = await withNotes(t, 'proof', ['p1'])
      const record = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: NOTE, rkey: 'p1' } }))
      const res = t.ok(await t.query('com.atproto.sync.getRecord', { query: { did: s.did, collection: NOTE, rkey: 'p1' } }))
      const proof = await verifyRecordProof(res.bytes, s.did, await t.signingKey(s.did), NOTE, 'p1', record.body.cid)
      t.check(proof.ok, `The proof does not verify: ${!proof.ok && proof.error}`)
    },
    plc,
  ),

  sad(
    'sync getRecord of a deleted record does not prove it exists',
    async (t) => {
      const s = await withNotes(t, 'gone', ['g1'])
      t.ok(await t.procedure('com.atproto.repo.deleteRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'g1' } }))
      const res = await t.query('com.atproto.sync.getRecord', { query: { did: s.did, collection: NOTE, rkey: 'g1' } })
      if (res.status >= 400) return t.check(res.status === 400 || res.status === 404, `Expected 400 or 404, got ${res.status}.`)
      // A 200 must carry a proof that the record is absent.
      const proof = await verifyRecordProof(res.bytes, s.did, await t.signingKey(s.did), NOTE, 'g1', null)
      t.check(proof.ok, `The response does not prove the record is gone: ${!proof.ok && proof.error}`)
    },
    plc,
  ),

  sad('sync getRecord of an unknown DID fails', async (t) => {
    const res = await t.query('com.atproto.sync.getRecord', { query: { did: UNKNOWN_DID, collection: NOTE, rkey: 'x' } })
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),

  happy('getBlocks returns the blocks asked for', async (t) => {
    const s = await t.createAccount('blocks')
    const latest = t.ok(await t.query('com.atproto.sync.getLatestCommit', { query: { did: s.did } }))
    const res = t.ok(await t.query('com.atproto.sync.getBlocks', { query: { did: s.did, cids: [latest.body.cid] } }))
    const car = await carBlocks(res.bytes)
    t.check(car?.cids.includes(latest.body.cid), 'The CAR does not hold the commit block.')
  }),

  sad('getBlocks of a CID the repo does not have does not return it', async (t) => {
    const s = await t.createAccount('noblocks')
    // A raw-codec CID, which no repo block can be.
    const missing = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'
    const res = await t.query('com.atproto.sync.getBlocks', { query: { did: s.did, cids: [missing] } })
    if (res.status >= 400) return
    const car = await carBlocks(res.bytes)
    t.check(car && !car.cids.includes(missing), 'A 200 must be a CAR without the missing block.')
  }),

  happy('getRepoStatus reports an active repo and its revision', async (t) => {
    const s = await t.createAccount('status')
    const res = t.ok(await t.query('com.atproto.sync.getRepoStatus', { query: { did: s.did } }))
    t.check(res.body.active === true, `active is ${res.body.active}.`)
    t.check(typeof res.body.rev === 'string', 'getRepoStatus has no rev.')
  }),

  sad('getRepoStatus of an unknown DID is RepoNotFound', async (t) => {
    t.fails(await t.query('com.atproto.sync.getRepoStatus', { query: { did: UNKNOWN_DID } }), 400, 'RepoNotFound')
  }),

  happy('listRepos keeps to the limit and pages on with its cursor', async (t) => {
    // Two accounts, so there is always a second page at a limit of 1.
    await t.createAccount('limita')
    await t.createAccount('limitb')
    const first = t.ok(await t.query('com.atproto.sync.listRepos', { label: 'listRepos with a limit of 1', ignore: ['repos', 'cursor'], query: { limit: 1 } }))
    t.check(first.body.repos.length === 1, `listRepos with a limit of 1 returned ${first.body.repos.length} repos.`)
    t.check(first.body.cursor, 'listRepos gives no cursor while more repos are left.')
    const second = t.ok(await t.query('com.atproto.sync.listRepos', { label: 'listRepos next page', ignore: ['repos', 'cursor'], query: { limit: 1, cursor: first.body.cursor } }))
    t.check(second.body.repos.length === 1, `The second page returned ${second.body.repos.length} repos.`)
    t.check(second.body.repos[0].did !== first.body.repos[0].did, 'The second page repeats the first.')
  }),

  happy('listRepos pages through every repo', async (t) => {
    const s = await t.createAccount('listed')
    const seen: { did: string; head: string; rev: string; active?: boolean }[] = []
    let cursor: string | undefined
    for (let page = 1; page <= 50; page++) {
      const res = t.ok(await t.query('com.atproto.sync.listRepos', { label: page === 1 ? 'listRepos first page' : 'listRepos next page', quiet: page > 1, ignore: ['repos', 'cursor'], query: { limit: 100, cursor } }))
      seen.push(...res.body.repos)
      cursor = res.body.cursor
      if (!cursor || !res.body.repos.length) break
    }
    const mine = seen.find((r) => r.did === s.did)
    t.check(mine, 'listRepos does not list the new account.')
    t.check(mine!.head && mine!.rev, 'The listed repo has no head or rev.')
  }),

  sad('listRepos refuses a limit above 1000', async (t) => {
    t.fails(await t.query('com.atproto.sync.listRepos', { query: { limit: 5000 } }), 400)
  }),
])
