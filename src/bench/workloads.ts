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
  /** The stubs' control API, for workloads that need the AppView stub. */
  stubs?: string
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

/** An AppView answer of about the size a real one gives: a page of posts with their authors. */
function feedPage(accounts: Account[], rand: Random, n: number) {
  return Array.from({ length: n }, (_, i) => {
    const a = rand.pick(accounts)
    const rkey = rkeyAt(a.index, i)
    return {
      post: {
        uri: `at://${a.session.did}/app.bsky.feed.post/${rkey}`,
        cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm',
        author: { did: a.session.did, handle: a.session.handle, displayName: `Bench ${a.index}`, avatar: `https://cdn.ditto.test/img/avatar/plain/${a.session.did}/bafkreih@jpeg`, labels: [], createdAt: '2025-01-01T00:00:00.000Z' },
        record: { $type: 'app.bsky.feed.post', text: 'A post from the bench, long enough to look like the posts people write on an ordinary day.', createdAt: '2025-01-01T00:00:00.000Z', langs: ['en'] },
        replyCount: rand.int(0, 40), repostCount: rand.int(0, 40), likeCount: rand.int(0, 400), quoteCount: rand.int(0, 5),
        indexedAt: '2025-01-01T00:00:00.000Z', labels: [],
      },
    }
  })
}

const appview: Workload = {
  name: 'appview',
  about: 'Signed-in app.bsky calls the PDS forwards to its AppView, as every screen of a client makes them: getTimeline 40%, getProfile 30%, listNotifications 20%, getPostThread 10%. The AppView is a stub that answers at once with pages of realistic size, so the time is the PDS\'s own.',
  async run(ctx) {
    await setupAppview(ctx)
    const rec = new Recorder()
    let n = 0
    await forDuration(ctx.seconds, ctx.concurrency, async (loop) => {
      const r = new Random(`${ctx.seed}:appview:${loop}:${n++}`)
      const account = chooser(ctx, r)()
      const did = account.session.did
      const x = r.next()
      if (x < 0.4) await ctx.client.call('getTimeline', 'GET', 'app.bsky.feed.getTimeline', { query: { limit: 50 }, session: account.session, rec })
      else if (x < 0.7) await ctx.client.call('getProfile', 'GET', 'app.bsky.actor.getProfile', { query: { actor: did }, session: account.session, rec })
      else if (x < 0.9) await ctx.client.call('listNotifications', 'GET', 'app.bsky.notification.listNotifications', { query: { limit: 30 }, session: account.session, rec })
      else await ctx.client.call('getPostThread', 'GET', 'app.bsky.feed.getPostThread', { query: { uri: `at://${did}/app.bsky.feed.post/${rkeyAt(account.index, 0)}` }, session: account.session, rec })
    })
    return { recorder: rec.finish() }
  },
}

/** Gives the AppView stub answers of realistic size for the calls the PDS forwards, and checks the PDS forwards them. */
export async function setupAppview(ctx: { client: Client; stubs?: string; accounts: Account[]; seed: string }) {
    if (!ctx.stubs) throw new Error('The appview workload needs the ci network\'s stubs, which this target does not name.')
    const rand = new Random(`${ctx.seed}:appview`)
    const a = ctx.accounts[0]!
    const answers: Record<string, unknown> = {
      'app.bsky.feed.getTimeline': { cursor: 'next', feed: feedPage(ctx.accounts, rand, 50) },
      'app.bsky.actor.getProfile': { did: a.session.did, handle: a.session.handle, displayName: 'Bench', description: 'A bench account.', followersCount: 120, followsCount: 80, postsCount: 300, indexedAt: '2025-01-01T00:00:00.000Z', viewer: { muted: false, blockedBy: false }, labels: [] },
      'app.bsky.notification.listNotifications': { cursor: 'next', notifications: feedPage(ctx.accounts, rand, 30).map((f) => ({ uri: f.post.uri, cid: f.post.cid, author: f.post.author, reason: 'like', record: { $type: 'app.bsky.feed.like', subject: { uri: f.post.uri, cid: f.post.cid }, createdAt: '2025-01-01T00:00:00.000Z' }, isRead: false, indexedAt: '2025-01-01T00:00:00.000Z', labels: [] })) },
      'app.bsky.feed.getPostThread': { thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: feedPage(ctx.accounts, rand, 1)[0]!.post, replies: feedPage(ctx.accounts, rand, 10).map((f) => ({ $type: 'app.bsky.feed.defs#threadViewPost', post: f.post, replies: [] })) } },
    }
    for (const [nsid, body] of Object.entries(answers)) {
      const res = await fetch(`${ctx.stubs}/_stubs/appview/respond`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nsid, body, record: false }) })
      if (!res.ok) throw new Error(`The AppView stub refused the answer for ${nsid}: ${res.status}.`)
    }
    // The PDS has to forward, not answer on its own: the stub's timeline is the only one with these 50 posts.
    const check = await ctx.client.call('check', 'GET', 'app.bsky.feed.getTimeline', { query: { limit: 50 }, session: a.session })
    if (check.json?.feed?.length !== 50 || check.json.feed[0]?.post?.uri !== (answers['app.bsky.feed.getTimeline'] as { feed: { post: { uri: string } }[] }).feed[0]!.post.uri) {
      throw new Error(`getTimeline did not come from the AppView stub: ${check.status} ${check.error ?? String(JSON.stringify(check.json)).slice(0, 200)}`)
    }
}

export const WORKLOADS: Workload[] = [writes, reads, sync, neighbors, firehose, appview]
