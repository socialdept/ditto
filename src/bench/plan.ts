// What a bench run writes into each PDS: how many accounts, how many records each one holds, and the records
// themselves. Everything comes from the run's seed, so every target gets the same accounts and records, and a run can
// be repeated.

import { Random } from '../random.ts'

export type Size = {
  name: string
  accounts: number
  /** Records across every account, the whales included. */
  records: number
  /** The record counts of the largest accounts. */
  whales: number[]
}

export const SIZES: Record<string, Size> = {
  tiny: { name: 'tiny', accounts: 50, records: 20_000, whales: [5_000] },
  S: { name: 'S', accounts: 1_000, records: 1_000_000, whales: [100_000] },
  M: { name: 'M', accounts: 10_000, records: 30_000_000, whales: [1_000_000, 3_000_000] },
  L: { name: 'L', accounts: 50_000, records: 300_000_000, whales: [1_000_000, 5_000_000, 10_000_000] },
}

/** The collections records are written to, with each one's share of the records. Shaped like the network's repos. */
export const MIX = [
  { collection: 'app.bsky.feed.like', share: 0.45 },
  { collection: 'app.bsky.feed.post', share: 0.2 },
  { collection: 'app.bsky.graph.follow', share: 0.15 },
  { collection: 'app.bsky.feed.repost', share: 0.12 },
  { collection: 'app.bsky.graph.block', share: 0.04 },
  { collection: 'app.bsky.graph.listitem', share: 0.04 },
] as const

export type Collection = (typeof MIX)[number]['collection']

export type AccountPlan = {
  index: number
  /** The handle's first label, such as b0042. */
  name: string
  records: number
  whale: boolean
}

/**
 * Splits the size's records across its accounts. The whales get their counts, and the rest follow a long tail: most
 * accounts are small and a few are large, as on the network. Every account gets at least one record.
 */
export function planAccounts(size: Size, seed: string): AccountPlan[] {
  const rand = new Random(`${seed}:accounts`)
  const rest = size.accounts - size.whales.length
  const left = size.records - size.whales.reduce((a, b) => a + b, 0)
  if (rest < 1 || left < rest) throw new Error(`Size ${size.name} leaves too few records for its accounts.`)
  // Log-normal weights, sigma 1.5, which puts about half the records in the largest tenth of the accounts.
  const weights = Array.from({ length: rest }, () => Math.exp(1.5 * gaussian(rand)))
  const total = weights.reduce((a, b) => a + b, 0)
  const counts = weights.map((w) => Math.max(1, Math.floor((w / total) * left)))
  // Rounding leaves a few records over, which go to the first accounts.
  let over = left - counts.reduce((a, b) => a + b, 0)
  for (let i = 0; over > 0; i = (i + 1) % rest, over--) counts[i]!++
  const all = [...size.whales.map((records) => ({ records, whale: true })), ...counts.map((records) => ({ records, whale: false }))]
  return all.map((a, index) => ({ index, name: `b${String(index).padStart(5, '0')}`, ...a }))
}

function gaussian(rand: Random) {
  const u = Math.max(rand.next(), 1e-12)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand.next())
}

/** Which collection an account's record at an index is in. Fixed by the seed, so reads can name records without listing. */
export function collectionAt(rand: Random): Collection {
  let x = rand.next()
  for (const m of MIX) {
    if ((x -= m.share) < 0) return m.collection
  }
  return MIX[0].collection
}

const S32 = '234567abcdefghijklmnopqrstuvwxyz'

/** A TID for a time in microseconds and a clock id, as the spec lays it out. */
export function tid(micros: number, clock = 0): string {
  let n = (BigInt(Math.floor(micros)) << 10n) | BigInt(clock & 1023)
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)]! + out
    n >>= 5n
  }
  return out
}

/** The first record key of every account, so the keys are TIDs from a fixed time and stay the same across runs. */
const BASE_MICROS = Date.UTC(2025, 0, 1) * 1000

/** The record key of an account's record at an index. */
export const rkeyAt = (account: number, index: number) => tid(BASE_MICROS + index * 1000, account % 1024)

/** A CID for strong refs. Its block need not exist. */
const CID = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'

/** A record for a collection, valid against the reference's lexicons, pointing at the given account where it needs a subject. */
export function recordFor(collection: Collection, rand: Random, subjectDid: string, createdAt: string): Record<string, unknown> {
  const strongRef = () => ({ uri: `at://${subjectDid}/app.bsky.feed.post/${tid(BASE_MICROS + rand.int(0, 1e9))}`, cid: CID })
  switch (collection) {
    case 'app.bsky.feed.like':
    case 'app.bsky.feed.repost':
      return { $type: collection, subject: strongRef(), createdAt }
    case 'app.bsky.feed.post':
      return { $type: collection, text: words(rand, rand.int(3, 40)), langs: ['en'], createdAt }
    case 'app.bsky.graph.follow':
    case 'app.bsky.graph.block':
      return { $type: collection, subject: subjectDid, createdAt }
    case 'app.bsky.graph.listitem':
      return { $type: collection, subject: subjectDid, list: `at://${subjectDid}/app.bsky.graph.list/${tid(BASE_MICROS)}`, createdAt }
  }
}

const WORDS = 'the a of to and in is it you that he was for on are with as his they be at one have this from or had by word but what some we can out other were all there when up use your how said an each she which do their time if will way about many then them write would like so these her long make thing see him two has look more day could go come did number sound no most people my over know water than call first who may down side been now find'.split(' ')

function words(rand: Random, n: number) {
  return Array.from({ length: n }, () => rand.pick(WORDS)).join(' ')
}
