// Checks a PDS's firehose the way a relay following sync 1.1 does (atproto.com/specs/sync and specs/repository). Every
// frame is checked on its own and against what came before it for the same account:
//
// - #commit: the CAR's first root is the commit, which is in the CAR, signed with the account's key, for this repo and
//   rev. The rev is a TID, later than the last one, and since names the last one. prevData is the last commit's data.
//   Created and updated records are in the CAR, update and delete ops carry prev, create ops do not. Applying the ops in
//   reverse to the new MST, using only the CAR's blocks, gives prevData: the inductive check, which also proves every
//   new MST node and every node needed to invert the ops is in the CAR. The size limits the spec sets hold.
// - #sync: the CAR's first root is the commit, which is in the CAR, signed, for this did and rev. It resets the
//   account's state, so the next #commit chains from it.
// - #identity and #account: kept, so a scenario can check they arrived where the spec says.
// - seq increases across the whole stream.

import type { Cid } from '@atproto/lex-data'
import { decode } from '@atproto/lex-cbor'
import { MST, MemoryBlockstore, readCar, verifyCommitSig, type Commit } from '@atproto/repo'
import type { Frame } from './firehose.ts'

/** The sync spec's hard limits. */
export const LIMITS = { blocksBytes: 2_000_000, recordBytes: 1_000_000, ops: 200 }

/** How far in the future a rev's time may be, for clock drift between the PDS and ditto. */
const FUTURE_SLACK_MS = 5 * 60_000

export type Problem = { seq?: number; t?: string; did?: string; error: string }

type RepoState = { rev: string; data: string; commit: string }

/**
 * The account's #atproto keys as did:keys, the current one and any it had before. A commit signed with any of them
 * passes, since a stream read after a key rotation holds commits signed before it. Empty when none can be found.
 */
export type KeyFor = (did: string) => Promise<string[]>

const B32 = '234567abcdefghijklmnopqrstuvwxyz'
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

/** The time a TID was made, in ms since the epoch. */
export function tidTime(tid: string): number {
  let n = 0n
  for (const c of tid) n = n * 32n + BigInt(B32.indexOf(c))
  return Number(n >> 10n) / 1000
}

async function anyKey(commit: Commit, keys: string[]) {
  for (const key of keys) if (await verifyCommitSig(commit, key)) return true
  return false
}

const str = (cid: unknown) => (cid == null ? undefined : String(cid))

export class FirehoseVerifier {
  readonly problems: Problem[] = []
  /** Every frame checked, in order. */
  readonly frames: Frame[] = []
  /** How many commits the inductive check ran on, so a scenario can tell it was not skipped. */
  inverted = 0
  private repos = new Map<string, RepoState>()
  private lastSeq?: number

  /** now gives the PDS's time in ms, which runs ahead of ditto's when a scenario has moved its clock. */
  constructor(
    private keyFor: KeyFor,
    private now: () => number = Date.now,
  ) {}

  /** The last commit the stream gave for an account: its rev, its MST root and its CID. */
  state(did: string): RepoState | undefined {
    return this.repos.get(did)
  }

  /** Sets where an account's chain stands, as from getLatestCommit, so a stream joined later can be checked from there. */
  seed(did: string, state: RepoState) {
    this.repos.set(did, state)
  }

  /** Checks frames in order and returns the problems they added. */
  async checkAll(frames: Frame[]): Promise<Problem[]> {
    const before = this.problems.length
    for (const f of frames) await this.check(f)
    return this.problems.slice(before)
  }

  async check(frame: Frame): Promise<void> {
    this.frames.push(frame)
    if (frame.op !== 1) return
    const body = frame.body
    const did: string | undefined = body.repo ?? body.did
    const fail = (error: string) => void this.problems.push({ seq: body.seq, t: frame.t, did, error })
    if (typeof body.seq === 'number') {
      if (this.lastSeq !== undefined && body.seq <= this.lastSeq) fail(`seq ${body.seq} does not increase on ${this.lastSeq}.`)
      this.lastSeq = body.seq
    }
    if (frame.t === '#commit') return this.commit(body, fail)
    if (frame.t === '#sync') return this.sync(body, fail)
  }

  private async commit(body: Record<string, any>, fail: (error: string) => void) {
    const did: string = body.repo
    const prior = this.repos.get(did)
    const parsed = await this.parse(body.blocks, body.commit, did, body.rev, fail)
    if (!parsed) return
    const { commit, blocks } = parsed
    const ops: { action: string; path: string; cid?: Cid | null; prev?: Cid }[] = body.ops ?? []

    if (body.blocks.length > LIMITS.blocksBytes) fail(`The blocks are ${body.blocks.length} bytes, over the limit of ${LIMITS.blocksBytes}.`)
    if (ops.length > LIMITS.ops) fail(`The commit has ${ops.length} ops, over the limit of ${LIMITS.ops}.`)
    if (prior) {
      if (body.rev <= prior.rev) fail(`rev ${body.rev} is not later than the last rev, ${prior.rev}.`)
      if (body.since !== prior.rev) fail(`since is ${body.since}, the last rev is ${prior.rev}.`)
      if (body.prevData && str(body.prevData) !== prior.data) fail(`prevData is ${str(body.prevData)}, the last commit's data is ${prior.data}.`)
    }
    for (const op of ops) {
      if (op.action === 'create' || op.action === 'update') {
        const record = op.cid ? blocks.get(op.cid) : undefined
        if (!op.cid) fail(`The ${op.action} of ${op.path} has no cid.`)
        else if (!record) fail(`The block for ${op.path} is not in the CAR.`)
        else if (record.length > LIMITS.recordBytes) fail(`The record at ${op.path} is ${record.length} bytes, over the limit of ${LIMITS.recordBytes}.`)
      }
      if (op.action === 'delete' && op.cid != null) fail(`The delete of ${op.path} has a cid.`)
      if ((op.action === 'update' || op.action === 'delete') && !op.prev) fail(`The ${op.action} of ${op.path} has no prev.`)
      if (op.action === 'create' && op.prev) fail(`The create of ${op.path} has a prev.`)
    }
    // A repo's first commit has no earlier state, so no since and no prevData. Every later one needs prevData.
    if (!body.prevData) {
      if (body.since || prior) fail('The commit has no prevData, so it cannot be checked by inverting its ops.')
    } else await this.invert(commit, ops, blocks, str(body.prevData)!, fail)

    this.repos.set(did, { rev: body.rev, data: String(commit.data), commit: String(body.commit) })
  }

  /** Applies the ops in reverse to the new MST, built only from the CAR's blocks, and compares the root with prevData. */
  private async invert(commit: Commit, ops: { action: string; path: string; prev?: Cid }[], blocks: Map<Cid, Uint8Array>, prevData: string, fail: (error: string) => void) {
    try {
      let mst = MST.load(new MemoryBlockstore(blocks as never), commit.data)
      for (const op of [...ops].reverse()) {
        if (op.action === 'create') mst = await mst.delete(op.path)
        else if (op.action === 'update') mst = await mst.update(op.path, op.prev!)
        else if (op.action === 'delete') mst = await mst.add(op.path, op.prev!)
      }
      const root = String(await mst.getPointer())
      this.inverted++
      if (root !== prevData) fail(`Inverting the ops gives ${root}, prevData is ${prevData}.`)
    } catch (err) {
      if (/missing|not found/i.test((err as Error).message)) fail(`A block needed to invert the ops is not in the CAR: ${(err as Error).message}`)
      else fail(`The ops could not be inverted: ${(err as Error).message}`)
    }
  }

  private async sync(body: Record<string, any>, fail: (error: string) => void) {
    const did: string = body.did
    const prior = this.repos.get(did)
    const parsed = await this.parse(body.blocks, undefined, did, body.rev, fail)
    if (!parsed) return
    if (prior && body.rev < prior.rev) fail(`The #sync rev ${body.rev} is earlier than the last rev, ${prior.rev}.`)
    this.repos.set(did, { rev: body.rev, data: String(parsed.commit.data), commit: parsed.cid })
  }

  /** Reads a frame's CAR and its commit, and checks what every commit-carrying frame must hold. */
  private async parse(car: Uint8Array | undefined, commitCid: Cid | undefined, did: string, rev: string, fail: (error: string) => void) {
    if (!car?.length) return void fail('The frame has no blocks.')
    let roots: Cid[]
    let blocks: Map<Cid, Uint8Array>
    try {
      ;({ roots, blocks } = (await readCar(car)) as unknown as { roots: Cid[]; blocks: Map<Cid, Uint8Array> })
    } catch (err) {
      return void fail(`The blocks are not a CAR: ${(err as Error).message}`)
    }
    const root = roots[0]
    if (!root) return void fail('The CAR has no root.')
    if (commitCid && String(root) !== String(commitCid)) fail(`The CAR's first root is ${root}, the commit is ${commitCid}.`)
    const cid = commitCid ?? root
    const bytes = (blocks as unknown as { get(c: Cid): Uint8Array | undefined }).get(cid)
    if (!bytes) return void fail('The commit block is not in the CAR.')
    const commit = decode(bytes) as unknown as Commit
    if (commit.did !== did) fail(`The commit is for ${commit.did}, the frame says ${did}.`)
    if (commit.rev !== rev) fail(`The commit's rev is ${commit.rev}, the frame says ${rev}.`)
    if (!TID_RE.test(rev ?? '')) fail(`rev ${rev} is not a TID.`)
    else if (tidTime(rev) > this.now() + FUTURE_SLACK_MS) fail(`rev ${rev} is from ${new Date(tidTime(rev)).toISOString()}, in the future.`)
    const keys = await this.keyFor(did)
    if (!keys.length) fail(`No signing key was found for ${did}.`)
    else if (!(await anyKey(commit, keys))) fail("The commit's signature does not verify with the account's key.")
    return { commit, blocks, cid: String(cid) }
  }
}
