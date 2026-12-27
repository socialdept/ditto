// Paced bench plans: load at a set rate of requests per second, the way a PDS sees traffic in production, instead of
// as many requests as the loops can push. A plan is a list of steps run one after another on the seeded PDS. A step can
// change the PDS's CPU and memory limits, hold a steady mix of reads and writes at a rate, and add a spike on top: a
// relay crawling every repo again, a wave of sign-ups, or a burst of uploads. Each step's latency, the rate it reached
// and, from the host, its CPU and memory are what tell where a limit stops being enough.

import { decodeAll } from '@atproto/lex-cbor'
import { Random } from '../random.ts'
import { Client, pool, Recorder, type Session } from './measure.ts'
import { recordFor, rkeyAt } from './plan.ts'
import { collectionOf, type Account } from './seed.ts'
import { setupAppview } from './workloads.ts'

/** What the posts carry. Each mix sets how often requests upload or fetch a blob, and how large the blobs are. */
export type MediaMix = 'text' | 'mixed' | 'media'

type BlobShape = { share: number; mime: string; minKB: number; maxKB: number }

/** The blobs of each mix: their kinds, shares and sizes. Video is uploaded whole, as a video service does. */
export const MEDIA: Record<MediaMix, { blobs: BlobShape[]; uploadWeight: number; getBlobWeight: number }> = {
  text: { blobs: [{ share: 1, mime: 'image/jpeg', minKB: 150, maxKB: 400 }], uploadWeight: 0.1, getBlobWeight: 3 },
  mixed: { blobs: [{ share: 0.9, mime: 'image/jpeg', minKB: 200, maxKB: 1000 }, { share: 0.1, mime: 'video/mp4', minKB: 3000, maxKB: 10000 }], uploadWeight: 0.4, getBlobWeight: 6 },
  media: { blobs: [{ share: 0.7, mime: 'image/jpeg', minKB: 500, maxKB: 2000 }, { share: 0.3, mime: 'video/mp4', minKB: 10000, maxKB: 40000 }], uploadWeight: 1.2, getBlobWeight: 10 },
}

export type Limits = { cpus: string; memory: string }

export type Step = {
  name: string
  /** Sets the PDS's CPU and memory before the step. A step with only limits changes them and measures nothing. */
  limits?: Limits
  seconds?: number
  /** Steady requests per second, across every account. 0 or missing holds no steady load. */
  rate?: number
  mix?: MediaMix
  /** Live subscribeRepos consumers held open through the step, as relays are. Default 3. */
  consumers?: number
  spike?: 'recrawl' | 'signups' | 'uploads'
  /** Sign-ups or uploads per second for those spikes. */
  spikeRate?: number
  /** getRepo calls at once for a recrawl. Default 4. */
  crawlers?: number
  /** Skip the step when an earlier step in the same group, at this rate or lower, was saturated. */
  group?: string
}

export type PacedPlan = {
  /** Blobs uploaded and posted before the steps, for getBlob to fetch. */
  blobs?: number
  blobMix?: MediaMix
  /** When a step counts as saturated. Defaults: p95 over 1500 ms, under 90% of the rate reached, over 2% errors. */
  saturation?: { p95Ms?: number; reached?: number; errors?: number }
  steps: Step[]
}

export type StepContext = {
  client: Client
  stubs?: string
  handleDomain: string
  accounts: Account[]
  seed: string
  /** Changes the PDS's limits through the operator. */
  setLimits: (limits: Limits) => Promise<string[]>
  log: (line: string) => void
}

export type StepResult = {
  name: string
  startedAt: number
  endedAt: number
  ops: ReturnType<Recorder['summary']>
  notes: Record<string, number | string>
  failed?: string
  skipped?: string
}

const now = () => new Date().toISOString()
const CAP = 4000
const TIMEOUT_MS = 60_000

/** Random bytes behind a JPEG or MP4 header, so the PDS reads the type it would from a real file. */
function blobBytes(rand: Random, shape: BlobShape): Uint8Array {
  const size = rand.int(shape.minKB, shape.maxKB) * 1024
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i += 4) {
    const v = (rand.next() * 0xffffffff) >>> 0
    out[i] = v & 255
    out[i + 1] = (v >> 8) & 255
    out[i + 2] = (v >> 16) & 255
    out[i + 3] = v >>> 24
  }
  const header = shape.mime === 'video/mp4' ? [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32] : [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]
  out.set(header, 0)
  return out
}

function pickShape(rand: Random, mix: MediaMix): BlobShape {
  let x = rand.next()
  for (const b of MEDIA[mix].blobs) if ((x -= b.share) < 0) return b
  return MEDIA[mix].blobs[0]!
}

type BlobRef = { did: string; cid: string }

/** Uploads a blob as the account and posts it, as an app does, so the PDS keeps it. */
async function uploadAndPost(client: Client, account: Account, rand: Random, mix: MediaMix, rec: Recorder, op = 'uploadBlob'): Promise<BlobRef | undefined> {
  const shape = pickShape(rand, mix)
  const bytes = blobBytes(rand, shape)
  const tag = shape.mime === 'video/mp4' ? ' (video)' : ''
  const started = performance.now()
  let res: Response | undefined
  let error: string | undefined
  try {
    res = await fetch(new URL('/xrpc/com.atproto.repo.uploadBlob', client.url), { method: 'POST', headers: { authorization: `Bearer ${account.session.accessJwt}`, 'content-type': shape.mime }, body: bytes, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    error = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  }
  const body: any = res ? await res.json().catch(() => undefined) : undefined
  if (res?.status === 400 && body?.error === 'ExpiredToken') {
    await client.refresh(account.session)
    return uploadAndPost(client, account, rand, mix, rec, op)
  }
  rec.add({ op: `${op}${tag}`, ms: performance.now() - started, ok: !!res?.ok, status: res?.status ?? 0, ...(error ? { error } : {}) })
  if (!res?.ok || !body?.blob) return undefined
  const blob = body.blob
  const embed = shape.mime === 'video/mp4' ? { $type: 'app.bsky.embed.video', video: blob, aspectRatio: { width: 16, height: 9 } } : { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: 'A bench image.', aspectRatio: { width: 4, height: 3 } }] }
  await client.call('createRecord (post with media)', 'POST', 'com.atproto.repo.createRecord', { body: { repo: account.session.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: 'A bench post with media.', createdAt: now(), embed } }, session: account.session, rec })
  return { did: account.session.did, cid: blob.ref.$link }
}

/** A request of the steady mix, chosen by weight. */
type Op = { weight: number; run: (rand: Random) => Promise<unknown> }

function steadyOps(ctx: StepContext, mix: MediaMix, rec: Recorder, blobs: BlobRef[]): Op[] {
  const others = ctx.accounts.filter((a) => !a.whale)
  const any = (rand: Random) => rand.pick(others.length ? others : ctx.accounts)
  const seeded = (a: Account, rand: Random) => {
    const i = rand.int(0, a.records - 1)
    return { collection: collectionOf(a, i), rkey: rkeyAt(a.index, i) }
  }
  const created: { account: Account; collection: string; rkey: string }[] = []
  const c = ctx.client
  const ops: Op[] = [
    // Signed-in app calls the PDS forwards to its AppView.
    { weight: 10, run: (r) => { const a = any(r); return c.call('getTimeline', 'GET', 'app.bsky.feed.getTimeline', { query: { limit: 50 }, session: a.session, rec }) } },
    { weight: 6, run: (r) => { const a = any(r); return c.call('getProfile', 'GET', 'app.bsky.actor.getProfile', { query: { actor: a.session.did }, session: a.session, rec }) } },
    { weight: 6, run: (r) => { const a = any(r); return c.call('listNotifications', 'GET', 'app.bsky.notification.listNotifications', { query: { limit: 30 }, session: a.session, rec }) } },
    { weight: 3, run: (r) => { const a = any(r); return c.call('getPostThread', 'GET', 'app.bsky.feed.getPostThread', { query: { uri: `at://${a.session.did}/app.bsky.feed.post/${rkeyAt(a.index, 0)}` }, session: a.session, rec }) } },
    // Signed-in calls the PDS answers itself.
    { weight: 2, run: (r) => { const a = any(r); return c.call('getPreferences', 'GET', 'app.bsky.actor.getPreferences', { session: a.session, rec }) } },
    { weight: 3, run: (r) => { const a = any(r); return c.call('getSession', 'GET', 'com.atproto.server.getSession', { session: a.session, rec }) } },
    { weight: 4, run: () => c.call('describeServer', 'GET', 'com.atproto.server.describeServer', { rec }) },
    // Unauthenticated reads, from AppViews, crawlers and other apps.
    { weight: 16, run: (r) => { const a = any(r); const s = seeded(a, r); return c.call('getRecord', 'GET', 'com.atproto.repo.getRecord', { query: { repo: a.session.did, ...s }, rec }) } },
    { weight: 12, run: (r) => { const a = any(r); const s = seeded(a, r); return c.call('listRecords', 'GET', 'com.atproto.repo.listRecords', { query: { repo: a.session.did, collection: s.collection, limit: 50 }, rec }) } },
    { weight: 3, run: (r) => { const a = any(r); return c.call('describeRepo', 'GET', 'com.atproto.repo.describeRepo', { query: { repo: a.session.did }, rec }) } },
    { weight: 5, run: (r) => { const a = any(r); return c.call('getLatestCommit', 'GET', 'com.atproto.sync.getLatestCommit', { query: { did: a.session.did }, rec }) } },
    { weight: 2, run: (r) => { const a = any(r); return c.call('getRepoStatus', 'GET', 'com.atproto.sync.getRepoStatus', { query: { did: a.session.did }, rec }) } },
    { weight: 2, run: (r) => { const a = any(r); const s = seeded(a, r); return c.call('sync.getRecord', 'GET', 'com.atproto.sync.getRecord', { query: { did: a.session.did, ...s }, rec, bytes: true }) } },
    { weight: 2, run: (r) => { const a = any(r); return c.call('getRepo', 'GET', 'com.atproto.sync.getRepo', { query: { did: a.session.did }, rec, bytes: true }) } },
    { weight: MEDIA[mix].getBlobWeight, run: (r) => { if (!blobs.length) return Promise.resolve(); const b = r.pick(blobs); return c.call('getBlob', 'GET', 'com.atproto.sync.getBlob', { query: { did: b.did, cid: b.cid }, rec, bytes: true }) } },
    // Writes.
    {
      weight: 4,
      run: async (r) => {
        const a = any(r)
        const collection = r.pick(['app.bsky.feed.like', 'app.bsky.feed.like', 'app.bsky.feed.post', 'app.bsky.graph.follow', 'app.bsky.feed.repost'] as const)
        const res = await c.call('createRecord', 'POST', 'com.atproto.repo.createRecord', { body: { repo: a.session.did, collection, record: recordFor(collection, r, any(r).session.did, now()) }, session: a.session, rec })
        const rkey = typeof res.json?.uri === 'string' ? res.json.uri.split('/').pop() : undefined
        if (rkey && created.length < 10_000) created.push({ account: a, collection, rkey })
      },
    },
    { weight: 1, run: (r) => { const a = any(r); return c.call('putRecord', 'POST', 'com.atproto.repo.putRecord', { body: { repo: a.session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: `bench ${r.int(0, 1e6)}`, description: 'A bench account.' } }, session: a.session, rec }) } },
    {
      weight: 1,
      run: (r) => {
        const x = created.length ? created.splice(r.int(0, created.length - 1), 1)[0]! : undefined
        if (!x) return Promise.resolve()
        return c.call('deleteRecord', 'POST', 'com.atproto.repo.deleteRecord', { body: { repo: x.account.session.did, collection: x.collection, rkey: x.rkey }, session: x.account.session, rec })
      },
    },
    { weight: 0.5, run: (r) => { const a = any(r); const subject = any(r).session.did; const n = r.int(2, 6); return c.call('applyWrites', 'POST', 'com.atproto.repo.applyWrites', { body: { repo: a.session.did, writes: Array.from({ length: n }, () => ({ $type: 'com.atproto.repo.applyWrites#create', collection: 'app.bsky.feed.like', value: recordFor('app.bsky.feed.like', r, subject, now()) })) }, session: a.session, rec }) } },
    { weight: MEDIA[mix].uploadWeight, run: async (r) => { const ref = await uploadAndPost(c, any(r), r, mix, rec); if (ref && blobs.length < 2000) blobs.push(ref) } },
  ]
  return ops
}

function chooser(ops: Op[]) {
  const total = ops.reduce((a, o) => a + o.weight, 0)
  return (rand: Random) => {
    let x = rand.next() * total
    for (const o of ops) if ((x -= o.weight) < 0) return o
    return ops[ops.length - 1]!
  }
}

/** Fires `fire` at Poisson arrivals at `rate` per second for `seconds`, without waiting for answers. */
async function paced(rate: number, seconds: number, seedText: string, fire: (rand: Random) => Promise<unknown>) {
  const rand = new Random(seedText)
  const started = performance.now()
  const end = started + seconds * 1000
  const inflight = new Set<Promise<unknown>>()
  let next = started
  let fired = 0
  let shed = 0
  let maxInflight = 0
  for (;;) {
    next += (-Math.log(1 - rand.next()) / rate) * 1000
    if (next > end) break
    const wait = next - performance.now()
    if (wait > 1) await Bun.sleep(wait)
    if (inflight.size >= CAP) {
      shed++
      continue
    }
    const p: Promise<unknown> = fire(new Random(`${seedText}:${fired++}`))
      .catch(() => {})
      .finally(() => inflight.delete(p))
    inflight.add(p)
    maxInflight = Math.max(maxInflight, inflight.size)
  }
  const left = inflight.size
  await Promise.race([Promise.all(inflight), Bun.sleep(TIMEOUT_MS)])
  return { fired, shed, maxInflight, leftAtEnd: left }
}

/** Opens live subscribeRepos consumers and records each commit's lag. */
async function consumers(url: string, n: number, rec: Recorder) {
  const sockets: WebSocket[] = []
  const wsUrl = new URL('/xrpc/com.atproto.sync.subscribeRepos', url.replace(/^http/, 'ws')).toString()
  for (let i = 0; i < n; i++) {
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(wsUrl)
      ws.binaryType = 'arraybuffer'
      ws.onmessage = (ev) => {
        try {
          const [header, body] = [...decodeAll(new Uint8Array(ev.data as ArrayBuffer))] as [{ t?: string }, any]
          if (header.t === '#commit' && typeof body?.time === 'string') rec.add({ op: 'firehose lag', ms: Math.max(0, Date.now() - Date.parse(body.time)), ok: true, status: 200 })
        } catch {}
      }
      ws.onopen = () => resolve()
      ws.onerror = () => resolve()
      sockets.push(ws)
    })
  }
  return () => sockets.forEach((s) => s.close())
}

async function recrawl(ctx: StepContext, crawlers: number, rec: Recorder, until: () => boolean) {
  const dids: string[] = []
  let cursor: string | undefined
  do {
    const res = await ctx.client.call('listRepos', 'GET', 'com.atproto.sync.listRepos', { query: { limit: 1000, ...(cursor ? { cursor } : {}) }, rec })
    for (const r of res.json?.repos ?? []) dids.push(r.did)
    cursor = res.json?.cursor
  } while (cursor)
  let bytes = 0
  let done = 0
  const started = performance.now()
  const whales = new Set(ctx.accounts.filter((a) => a.whale).map((a) => a.session.did))
  await pool(dids, crawlers, async (did) => {
    if (until()) return
    const res = await ctx.client.call(whales.has(did) ? 'getRepo (crawl, whale)' : 'getRepo (crawl)', 'GET', 'com.atproto.sync.getRepo', { query: { did }, rec, bytes: true })
    bytes += res.bytes?.length ?? 0
    done++
  })
  return { repos: dids.length, crawled: done, seconds: Math.round((performance.now() - started) / 100) / 10, mb: Math.round(bytes / 1e5) / 10 }
}

/** Uploads and posts `n` blobs across the accounts, for getBlob to fetch. */
export async function seedBlobs(ctx: StepContext, n: number, mix: MediaMix): Promise<BlobRef[]> {
  const rec = new Recorder()
  const refs: BlobRef[] = []
  const rand = new Random(`${ctx.seed}:blobs`)
  const items = Array.from({ length: n }, (_, i) => ({ i, account: rand.pick(ctx.accounts.filter((a) => !a.whale)) }))
  await pool(items, 8, async ({ i, account }) => {
    const ref = await uploadAndPost(ctx.client, account, new Random(`${ctx.seed}:blob:${i}`), mix, rec)
    if (ref) refs.push(ref)
  })
  return refs
}

export async function runPlan(ctx: StepContext, plan: PacedPlan, onStep: (r: StepResult) => Promise<void>): Promise<StepResult[]> {
  const sat = { p95Ms: 1500, reached: 0.9, errors: 0.02, ...plan.saturation }
  const results: StepResult[] = []
  const saturatedAt = new Map<string, number>()
  if (ctx.stubs) await setupAppview(ctx)
  let blobs: BlobRef[] = []
  if (plan.blobs) {
    ctx.log(`Uploading ${plan.blobs} blobs (${plan.blobMix ?? 'mixed'})`)
    blobs = await seedBlobs(ctx, plan.blobs, plan.blobMix ?? 'mixed')
    ctx.log(`  ${blobs.length} blobs posted`)
  }
  let limits: Limits | undefined
  for (const [n, step] of plan.steps.entries()) {
    if (step.limits) {
      limits = step.limits
      saturatedAt.clear()
      ctx.log(`Limits: ${step.limits.cpus} CPUs, ${step.limits.memory}`)
      const steps = await ctx.setLimits(step.limits)
      for (const s of steps) ctx.log(`  ${s}`)
    }
    if (!step.seconds) continue
    const label = limits ? `${step.name} @ ${limits.cpus} CPU ${limits.memory}` : step.name
    const rate = step.rate ?? 0
    const group = step.group ? `${step.group}` : undefined
    const at = group ? saturatedAt.get(group) : undefined
    if (at !== undefined && rate >= at) {
      const r: StepResult = { name: label, startedAt: Date.now(), endedAt: Date.now(), ops: [], notes: {}, skipped: `saturated at ${at}/s` }
      results.push(r)
      await onStep(r)
      ctx.log(`${label}: skipped, ${r.skipped}`)
      continue
    }
    ctx.log(`${label}: ${step.seconds} s at ${rate}/s${step.spike ? ` with ${step.spike}${step.spikeRate ? ` at ${step.spikeRate}/s` : ''}` : ''} (${step.mix ?? 'mixed'})`)
    const rec = new Recorder()
    const all = new Recorder()
    const proxy = { add: (t: Parameters<Recorder['add']>[0]) => (rec.add(t), t.op !== 'firehose lag' && all.add({ ...t, op: '(all requests)' })) } as unknown as Recorder
    const notes: Record<string, number | string> = { 'target per s': rate }
    const startedAt = Date.now()
    let failed: string | undefined
    try {
      const close = await consumers(ctx.client.url, step.consumers ?? 3, proxy)
      const mix = step.mix ?? 'mixed'
      const pick = chooser(steadyOps(ctx, mix, proxy, blobs))
      const stop = performance.now() + step.seconds * 1000
      const tasks: Promise<unknown>[] = []
      if (rate > 0) tasks.push(paced(rate, step.seconds, `${ctx.seed}:step${n}`, (r) => pick(r).run(r)).then((p) => Object.assign(notes, { shed: p.shed, 'max in flight': p.maxInflight, 'in flight at end': p.leftAtEnd })))
      else tasks.push(Bun.sleep(step.seconds * 1000))
      if (step.spike === 'recrawl') tasks.push(recrawl(ctx, step.crawlers ?? 4, proxy, () => performance.now() > stop).then((c) => Object.assign(notes, { 'repos crawled': `${c.crawled} of ${c.repos}`, 'crawl seconds': c.seconds, 'crawl MB': c.mb })))
      if (step.spike === 'signups') {
        let k = 0
        tasks.push(paced(step.spikeRate ?? 1, step.seconds, `${ctx.seed}:signups${n}`, async (r) => {
          const name = `s${n}x${k++}${r.int(0, 1e6)}`
          const handle = `${name}.${ctx.handleDomain}`
          const res = await ctx.client.call('createAccount (sign-up)', 'POST', 'com.atproto.server.createAccount', { body: { handle, email: `${name}@bench.ditto-mail.test`, password: `bench-${name}` }, rec: proxy })
          if (res.status !== 200) return
          const session: Session = { did: res.json.did, handle, accessJwt: res.json.accessJwt, refreshJwt: res.json.refreshJwt }
          await ctx.client.call('putRecord (new profile)', 'POST', 'com.atproto.repo.putRecord', { body: { repo: session.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: name } }, session, rec: proxy })
          await ctx.client.call('applyWrites (first follows)', 'POST', 'com.atproto.repo.applyWrites', { body: { repo: session.did, writes: Array.from({ length: 10 }, () => ({ $type: 'com.atproto.repo.applyWrites#create', collection: 'app.bsky.graph.follow', value: recordFor('app.bsky.graph.follow', r, r.pick(ctx.accounts).session.did, now()) })) }, session, rec: proxy })
        }).then((p) => Object.assign(notes, { 'sign-ups fired': p.fired })))
      }
      if (step.spike === 'uploads') {
        tasks.push(paced(step.spikeRate ?? 2, step.seconds, `${ctx.seed}:uploads${n}`, (r) => uploadAndPost(ctx.client, r.pick(ctx.accounts.filter((a) => !a.whale)), r, mix, proxy, 'uploadBlob (burst)')).then((p) => Object.assign(notes, { 'uploads fired': p.fired })))
      }
      await Promise.all(tasks)
      close()
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err)
    }
    rec.finish()
    all.finish()
    const total = all.summary()[0]
    const ops = [...(total ? [total] : []), ...rec.summary()]
    if (total && rate > 0) {
      const reached = total.count / step.seconds
      notes['reached per s'] = Math.round(reached * 10) / 10
      const errorShare = total.errors / Math.max(1, total.count)
      const saturated = reached < rate * sat.reached || total.p95 > sat.p95Ms || errorShare > sat.errors
      notes.saturated = saturated ? 'yes' : 'no'
      if (saturated && group) saturatedAt.set(group, Math.min(saturatedAt.get(group) ?? Infinity, rate))
    }
    const r: StepResult = { name: label, startedAt, endedAt: Date.now(), ops, notes, ...(failed ? { failed } : {}) }
    results.push(r)
    await onStep(r)
    const t = total ? `p50 ${total.p50} ms, p95 ${total.p95} ms, p99 ${total.p99} ms, ${total.errors} errors` : 'no requests'
    ctx.log(`  ${t}, ${Object.entries(notes).map(([k, v]) => `${k} ${v}`).join(', ')}${failed ? `, failed: ${failed}` : ''}`)
  }
  return results
}
