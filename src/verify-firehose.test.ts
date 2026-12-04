import { expect, test } from 'bun:test'
import { Secp256k1Keypair } from '@atproto/crypto'
import { BlockMap, MemoryBlockstore, Repo, WriteOpAction, blocksToCarFile, readCar, type RecordWriteOp } from '@atproto/repo'
import type { Frame } from './firehose.ts'
import { FirehoseVerifier, tidTime } from './verify-firehose.ts'

const DID = 'did:plc:verifierexample000000000'
const NOTE = 'com.example.ditto.note'

/**
 * A repo that makes #commit frames the way the reference PDS's sequencer does: the CAR holds the commit, the new MST
 * nodes and the covering proof of every op, and ops carry prev for updates and deletes.
 */
async function stream() {
  const key = await Secp256k1Keypair.create({ exportable: true })
  const storage = new MemoryBlockstore()
  let repo = await Repo.create(storage, DID, key)
  let seq = 0
  const frames: Frame[] = []
  const write = async (...ops: RecordWriteOp[]) => {
    const prevData = repo.data
    const prevCids = await Promise.all(ops.map((op) => repo.data.get(`${op.collection}/${op.rkey}`)))
    const commit = await repo.formatCommit(ops, key)
    await storage.applyCommit(commit)
    repo = await Repo.load(storage, commit.cid)
    const newCids = await Promise.all(ops.map((op) => repo.data.get(`${op.collection}/${op.rkey}`)))
    const body = {
      seq: ++seq,
      repo: DID,
      commit: commit.cid,
      rev: commit.rev,
      since: commit.since,
      blocks: await blocksToCarFile(commit.cid, commit.relevantBlocks),
      ops: ops.map((op, i) => ({
        action: op.action,
        path: `${op.collection}/${op.rkey}`,
        cid: op.action === WriteOpAction.Delete ? null : newCids[i],
        ...(op.action === WriteOpAction.Create ? {} : { prev: prevCids[i] }),
      })),
      prevData: await prevData.getPointer(),
      blobs: [],
      time: new Date().toISOString(),
    }
    frames.push({ op: 1, t: '#commit', body, at: 0 })
    return body
  }
  return { key, frames, write, repo: () => repo }
}

const create = (rkey: string): RecordWriteOp => ({ action: WriteOpAction.Create, collection: NOTE, rkey, record: { $type: NOTE, body: rkey } })
const update = (rkey: string, body: string): RecordWriteOp => ({ action: WriteOpAction.Update, collection: NOTE, rkey, record: { $type: NOTE, body } })
const del = (rkey: string): RecordWriteOp => ({ action: WriteOpAction.Delete, collection: NOTE, rkey })

/** A stream with enough records for a multi-level MST, then an update and a delete. */
async function history() {
  const s = await stream()
  for (let i = 0; i < 40; i++) await s.write(create(`r${String(i).padStart(3, '0')}`))
  await s.write(update('r005', 'changed'))
  await s.write(del('r010'))
  await s.write(create('x1'), update('r020', 'batched'), del('r030'))
  return s
}

const verifier = (key: Secp256k1Keypair) => new FirehoseVerifier(async () => [key.did()])

test('a stream made the way the reference makes it verifies', async () => {
  const s = await history()
  const v = verifier(s.key)
  expect(await v.checkAll(s.frames)).toEqual([])
  expect(v.state(DID)?.data).toBe(String(await s.repo().data.getPointer()))
})

test('a wrong prevData is caught', async () => {
  const s = await history()
  const last = s.frames.at(-1)!
  last.body.prevData = s.frames[0]!.body.prevData
  const problems = await verifier(s.key).checkAll(s.frames)
  expect(problems.map((p) => p.error).join('\n')).toContain('prevData is')
  expect(problems.map((p) => p.error).join('\n')).toContain('Inverting the ops gives')
})

test('a missing MST block is caught by the inversion', async () => {
  const s = await history()
  const last = s.frames.at(-1)!
  // Keep the commit and the records, drop one MST node.
  const blocks = new BlockMap()
  let dropped = false
  const cid = last.body.commit
  const car = await readCar(last.body.blocks)
  const records = new Set(last.body.ops.map((o: any) => String(o.cid)))
  car.blocks.forEach((bytes, c) => {
    if (!dropped && String(c) !== String(cid) && !records.has(String(c))) dropped = true
    else blocks.set(c, bytes)
  })
  expect(dropped).toBe(true)
  last.body.blocks = await blocksToCarFile(cid, blocks)
  const problems = await verifier(s.key).checkAll(s.frames)
  expect(problems.map((p) => p.error).join('\n')).toMatch(/not in the CAR/)
})

test('a rev that does not increase and a since that does not chain are caught', async () => {
  const s = await history()
  const [a, b] = [s.frames.at(-2)!, s.frames.at(-1)!]
  b.body.since = a.body.since
  const problems = await verifier(s.key).checkAll([...s.frames.slice(0, -2), b, a])
  const text = problems.map((p) => p.error).join('\n')
  expect(text).toContain('since is')
  expect(text).toMatch(/is not later than the last rev/)
  expect(text).toMatch(/does not increase/)
})

test('a commit signed with another key, a missing record block and a missing prev are caught', async () => {
  const s = await history()
  const other = await Secp256k1Keypair.create()
  expect((await new FirehoseVerifier(async () => [other.did()]).checkAll(s.frames.slice(0, 1))).map((p) => p.error)).toEqual([
    "The commit's signature does not verify with the account's key.",
  ])
  const last = s.frames.at(-1)!
  delete last.body.ops[1].prev
  last.body.ops[0].cid = s.frames[0]!.body.ops[0].cid
  const text = (await verifier(s.key).checkAll(s.frames)).map((p) => p.error).join('\n')
  expect(text).toContain('The update of com.example.ditto.note/r020 has no prev.')
  expect(text).toContain('The block for com.example.ditto.note/x1 is not in the CAR.')
})

test('a #sync resets the chain, and the next commit chains from it', async () => {
  const s = await history()
  const v = verifier(s.key)
  // Join the stream late: without the earlier frames, the #sync is what the next commit is checked against.
  const sync = s.frames.at(-2)!
  const syncFrame: Frame = { op: 1, t: '#sync', body: { seq: 100, did: DID, rev: sync.body.rev, blocks: sync.body.blocks, time: '' }, at: 0 }
  const next = { ...s.frames.at(-1)!, body: { ...s.frames.at(-1)!.body, seq: 101 } }
  expect(await v.checkAll([syncFrame, next])).toEqual([])
})

test("a repo's first commit needs no prevData, and a later one does", async () => {
  const s = await history()
  delete s.frames[0]!.body.prevData
  s.frames[0]!.body.since = null
  const later = s.frames[1]!
  delete later.body.prevData
  const text = (await verifier(s.key).checkAll(s.frames.slice(0, 2))).map((p) => `${p.seq} ${p.error}`)
  expect(text).toEqual(['2 The commit has no prevData, so it cannot be checked by inverting its ops.'])
})

test('tidTime reads the time out of a rev', () => {
  const now = Date.now()
  const rev = '3lb4kq5ujkr2a'
  expect(tidTime(rev)).toBeGreaterThan(Date.parse('2024-01-01'))
  expect(tidTime(rev)).toBeLessThan(now)
})
