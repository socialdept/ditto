// The load a bench run puts on each PDS, one workload at a time. Each runs for the run's duration with the run's
// concurrency and returns its timings. The shapes follow Cocoon's own perf harness, so numbers can be set side by side:
// a write mix with a few hot repos, unauthenticated reads, whole-repo sync, and firehose consumers.

import { decodeAll } from '@atproto/lex-cbor'
import { Random } from '../random.ts'
import { Client, forDuration, Recorder } from './measure.ts'
import { recordFor, rkeyAt } from './plan.ts'
import { collectionOf, type Account } from './seed.ts'

export type WorkloadContext = {
  client: Client
  accounts: Account[]
  seed: string
  seconds: number
  concurrency: number
}

export type Workload = { name: string; about: string; run: (ctx: WorkloadContext) => Promise<WorkloadResult> }
export type WorkloadResult = { recorder: Recorder; notes?: Record<string, number | string> }

/** A random account: a whale with whaleShare, one of three hot accounts with hotShare, any other otherwise. */
function chooser(ctx: WorkloadContext, rand: Random, { whaleShare = 0, hotShare = 0 } = {}) {
  const whales = ctx.accounts.filter((a) => a.whale)
  const others = ctx.accounts.filter((a) => !a.whale)
  const hot = others.slice(0, 3)
  return () => {
    const x = rand.next()
    if (x < whaleShare && whales.length) return rand.pick(whales)
    if (x < whaleShare + hotShare) return rand.pick(hot)
    return rand.pick(others)
  }
}

const now = () => new Date().toISOString()

const writes: Workload = {
  name: 'writes',
  about: 'createRecord 40%, applyWrites of 1 to 10 creates 25%, putRecord of the profile 15%, deleteRecord of a record this run made 20%. 10% of writes go to 3 hot accounts and 2% to the whales.',
  async run(ctx) {
    const rec = new Recorder()
    const created: { account: Account; collection: string; rkey: string }[][] = Array.from({ length: ctx.concurrency }, () => [])
    await forDuration(ctx.seconds, ctx.concurrency, async (loop) => {
      const rand = new Random(`${ctx.seed}:writes:${loop}:${created[loop]!.length}:${performance.now()}`)
      const account = chooser(ctx, rand, { whaleShare: 0.02, hotShare: 0.1 })()
      const subject = rand.pick(ctx.accounts).session.did
      const x = rand.next()
      const mine = created[loop]!
      if (x < 0.2 && mine.length) {
        const r = mine.splice(rand.int(0, mine.length - 1), 1)[0]!
        await ctx.client.call('deleteRecord', 'POST', 'com.atproto.repo.deleteRecord', { body: { repo: r.account.session.did, collection: r.collection, rkey: r.rkey }, session: r.account.session, rec })
      } else if (x < 0.35) {
        await ctx.client.call('putRecord', 'POST', 'com.atproto.repo.putRecord', { body: { repo: account.session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: `bench ${rand.int(0, 1e6)}`, description: 'A bench account.' } }, session: account.session, rec })
      } else if (x < 0.6) {
        const n = rand.int(1, 10)
        const ops = Array.from({ length: n }, () => ({ $type: 'com.atproto.repo.applyWrites#create', collection: 'app.bsky.feed.like', value: recordFor('app.bsky.feed.like', rand, subject, now()) }))
        await ctx.client.call('applyWrites', 'POST', 'com.atproto.repo.applyWrites', { body: { repo: account.session.did, writes: ops }, session: account.session, rec })
      } else {
        const collection = rand.bool() ? 'app.bsky.feed.like' : 'app.bsky.feed.post'
        const res = await ctx.client.call('createRecord', 'POST', 'com.atproto.repo.createRecord', { body: { repo: account.session.did, collection, record: recordFor(collection, rand, subject, now()) }, session: account.session, rec })
        const rkey = typeof res.json?.uri === 'string' ? res.json.uri.split('/').pop() : undefined
        if (rkey) mine.push({ account, collection, rkey })
      }
    })
    return { recorder: rec.finish() }
  },
}

/** A seeded record of an account, by its index. */
function seededRecord(account: Account, rand: Random) {
  const i = rand.int(0, account.records - 1)
  return { collection: collectionOf(account, i), rkey: rkeyAt(account.index, i), i }
}

const reads: Workload = {
  name: 'reads',
  about: 'Unauthenticated: repo.getRecord 30%, sync.getRecord with its proof 15%, listRecords 25% (a third of them from the middle of the collection), describeRepo 10%, getLatestCommit 10%, getRepoStatus 10%. 10% of reads are of the whales.',
  async run(ctx) {
    const rec = new Recorder()
    let n = 0
    await forDuration(ctx.seconds, ctx.concurrency, async (loop) => {
      const rand = new Random(`${ctx.seed}:reads:${loop}:${n++}`)
      const account = chooser(ctx, rand, { whaleShare: 0.1 })()
      const tag = account.whale ? ' (whale)' : ''
      const did = account.session.did
      const x = rand.next()
      if (x < 0.3) {
        const r = seededRecord(account, rand)
        await ctx.client.call(`getRecord${tag}`, 'GET', 'com.atproto.repo.getRecord', { query: { repo: did, collection: r.collection, rkey: r.rkey }, rec })
      } else if (x < 0.45) {
        const r = seededRecord(account, rand)
        await ctx.client.call(`sync.getRecord${tag}`, 'GET', 'com.atproto.sync.getRecord', { query: { did, collection: r.collection, rkey: r.rkey }, rec, bytes: true })
      } else if (x < 0.7) {
        const r = seededRecord(account, rand)
        const deep = rand.next() < 1 / 3
        await ctx.client.call(`listRecords${deep ? ' from the middle' : ''}${tag}`, 'GET', 'com.atproto.repo.listRecords', { query: { repo: did, collection: r.collection, limit: 50, ...(deep ? { cursor: r.rkey } : {}) }, rec })
      } else if (x < 0.8) {
        await ctx.client.call(`describeRepo${tag}`, 'GET', 'com.atproto.repo.describeRepo', { query: { repo: did }, rec })
      } else if (x < 0.9) {
        await ctx.client.call(`getLatestCommit${tag}`, 'GET', 'com.atproto.sync.getLatestCommit', { query: { did }, rec })
      } else {
        await ctx.client.call(`getRepoStatus${tag}`, 'GET', 'com.atproto.sync.getRepoStatus', { query: { did }, rec })
      }
    })
    return { recorder: rec.finish() }
  },
}

const sync: Workload = {
  name: 'sync',
  about: 'getRepo of whole repos, as a relay backfilling: one loop fetches the whales over and over, the others fetch other accounts. Bytes per second are in the notes.',
  async run(ctx) {
    const rec = new Recorder()
    let bytes = 0
    let n = 0
    const loops = Math.max(2, Math.min(8, ctx.concurrency))
    await forDuration(ctx.seconds, loops, async (loop) => {
      const rand = new Random(`${ctx.seed}:sync:${loop}:${n++}`)
      const account = loop === 0 ? chooser(ctx, rand, { whaleShare: 1 })() : chooser(ctx, rand)()
      const res = await ctx.client.call(account.whale ? 'getRepo (whale)' : 'getRepo', 'GET', 'com.atproto.sync.getRepo', { query: { did: account.session.did }, rec, bytes: true })
      bytes += res.bytes?.length ?? 0
    })
    rec.finish()
    return { recorder: rec, notes: { 'MB per second': Math.round((bytes / 1e6 / ((rec.endedAt - rec.startedAt) / 1000)) * 10) / 10, loops } }
  },
}

const neighbors: Workload = {
  name: 'neighbors',
  about: 'Half the loops write to the whales while the other half read records of small accounts. The small accounts\' latency, set against the reads workload, shows how much one large repo slows everyone else.',
  async run(ctx) {
    const rec = new Recorder()
    let n = 0
    const small = ctx.accounts.filter((a) => !a.whale && a.records < 2_000)
    await forDuration(ctx.seconds, ctx.concurrency, async (loop) => {
      const rand = new Random(`${ctx.seed}:neighbors:${loop}:${n++}`)
      if (loop % 2 === 0) {
        const whale = chooser(ctx, rand, { whaleShare: 1 })()
        const subject = rand.pick(ctx.accounts).session.did
        await ctx.client.call('createRecord (whale)', 'POST', 'com.atproto.repo.createRecord', { body: { repo: whale.session.did, collection: 'app.bsky.feed.like', record: recordFor('app.bsky.feed.like', rand, subject, now()) }, session: whale.session, rec })
      } else {
        const account = rand.pick(small.length ? small : ctx.accounts)
        const r = seededRecord(account, rand)
        await ctx.client.call('getRecord (small account)', 'GET', 'com.atproto.repo.getRecord', { query: { repo: account.session.did, collection: r.collection, rkey: r.rkey }, rec })
        const r2 = seededRecord(account, rand)
        await ctx.client.call('listRecords (small account)', 'GET', 'com.atproto.repo.listRecords', { query: { repo: account.session.did, collection: r2.collection, limit: 50 }, rec })
      }
    })
    return { recorder: rec.finish() }
  },
}

const firehose: Workload = {
  name: 'firehose',
  about: 'Live subscribeRepos consumers, one for every four loops, while the loops create records. The lag is the time from a commit\'s time to its arrival. One more consumer replays from cursor 0, and its events per second are in the notes.',
  async run(ctx) {
    const rec = new Recorder()
    const consumers = Math.max(1, Math.round(ctx.concurrency / 4))
    const wsUrl = (cursor?: number) => {
      const u = new URL('/xrpc/com.atproto.sync.subscribeRepos', ctx.client.url.replace(/^http/, 'ws'))
      if (cursor !== undefined) u.searchParams.set('cursor', String(cursor))
      return u.toString()
    }
    let events = 0
    const sockets: WebSocket[] = []
    const open = (url: string, onFrame: (t: string | undefined, body: any) => void) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(url)
        ws.binaryType = 'arraybuffer'
        ws.onmessage = (ev) => {
          try {
            const [header, body] = [...decodeAll(new Uint8Array(ev.data as ArrayBuffer))] as [{ t?: string }, any]
            onFrame(header.t, body)
          } catch {}
        }
        ws.onopen = () => resolve(ws)
        ws.onerror = () => reject(new Error('subscribeRepos refused the connection.'))
        sockets.push(ws)
      })
    for (let i = 0; i < consumers; i++) {
      await open(wsUrl(), (t, body) => {
        if (t !== '#commit' || typeof body?.time !== 'string') return
        events++
        rec.add({ op: 'firehose lag', ms: Math.max(0, Date.now() - Date.parse(body.time)), ok: true, status: 200 })
      })
    }
    let replayed = 0
    const replayStarted = performance.now()
    await open(wsUrl(0), () => {
      replayed++
    })
    let n = 0
    await forDuration(ctx.seconds, ctx.concurrency, async (loop) => {
      const rand = new Random(`${ctx.seed}:firehose:${loop}:${n++}`)
      const account = chooser(ctx, rand)()
      const subject = rand.pick(ctx.accounts).session.did
      await ctx.client.call('createRecord', 'POST', 'com.atproto.repo.createRecord', { body: { repo: account.session.did, collection: 'app.bsky.feed.like', record: recordFor('app.bsky.feed.like', rand, subject, now()) }, session: account.session, rec })
    })
    // Stragglers still in flight.
    await Bun.sleep(1000)
    const replaySeconds = (performance.now() - replayStarted) / 1000
    for (const ws of sockets) ws.close()
    return { recorder: rec.finish(), notes: { consumers, 'events per consumer': Math.round(events / consumers), 'replayed events per second': Math.round(replayed / replaySeconds), 'replayed events': replayed } }
  },
}

export const WORKLOADS: Workload[] = [writes, reads, sync, neighbors, firehose]
