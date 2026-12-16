// A lean XRPC client for load, and the numbers a bench run keeps for each call. Unlike src/xrpc.ts it keeps no
// transcript, since a run makes millions of calls.

export type Timing = { op: string; ms: number; ok: boolean; status: number; /** Why the call failed without an answer, for status 0. */ error?: string }

/** Latencies and errors for each operation, in one workload window. */
export class Recorder {
  private ops = new Map<string, { ms: number[]; errors: number; statuses: Record<string, number>; firstError?: string }>()
  readonly startedAt = Date.now()
  endedAt = 0

  add(t: Timing) {
    let o = this.ops.get(t.op)
    if (!o) this.ops.set(t.op, (o = { ms: [], errors: 0, statuses: {} }))
    if (t.error && !o.firstError) o.firstError = t.error
    o.ms.push(t.ms)
    if (!t.ok) {
      o.errors++
      o.statuses[t.status] = (o.statuses[t.status] ?? 0) + 1
    }
  }

  finish() {
    this.endedAt = Date.now()
    return this
  }

  summary(): OpSummary[] {
    const seconds = Math.max(0.001, ((this.endedAt || Date.now()) - this.startedAt) / 1000)
    return [...this.ops].map(([op, o]) => {
      const sorted = Float64Array.from(o.ms).sort()
      const at = (p: number) => round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0)
      return { op, count: sorted.length, errors: o.errors, ...(o.errors ? { errorStatuses: o.statuses } : {}), ...(o.firstError ? { firstError: o.firstError } : {}), perSecond: round(sorted.length / seconds), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(sorted[sorted.length - 1] ?? 0) }
    }).sort((a, b) => a.op.localeCompare(b.op))
  }
}

export type OpSummary = { op: string; count: number; errors: number; errorStatuses?: Record<string, number>; firstError?: string; perSecond: number; p50: number; p95: number; p99: number; max: number }

const round = (n: number) => Math.round(n * 100) / 100

export type Session = { did: string; handle: string; accessJwt: string; refreshJwt: string }

export class Client {
  constructor(readonly url: string) {}

  /** A call, timed, with its JSON or bytes. A token that expired is refreshed once. */
  async call(op: string, method: 'GET' | 'POST', nsid: string, opts: { query?: Record<string, string | number>; body?: unknown; session?: Session; admin?: string; rec?: Recorder; bytes?: boolean } = {}): Promise<{ status: number; json?: any; bytes?: Uint8Array; error?: string; ms: number }> {
    const res = await this.once(method, nsid, opts)
    if (res.status === 400 && opts.session && res.json?.error === 'ExpiredToken') {
      await this.refresh(opts.session)
      return this.call(op, method, nsid, opts)
    }
    opts.rec?.add({ op, ms: res.ms, ok: res.status >= 200 && res.status < 300, status: res.status, ...(res.error ? { error: res.error } : {}) })
    return res
  }

  private async once(method: 'GET' | 'POST', nsid: string, opts: { query?: Record<string, string | number>; body?: unknown; session?: Session; admin?: string; bytes?: boolean }) {
    const url = new URL(`/xrpc/${nsid}`, this.url)
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v))
    const headers: Record<string, string> = {}
    if (opts.session) headers.authorization = `Bearer ${opts.session.accessJwt}`
    if (opts.admin) headers.authorization = `Basic ${btoa(`admin:${opts.admin}`)}`
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
    const started = performance.now()
    let status = 0
    let json: any
    let bytes: Uint8Array | undefined
    let error: string | undefined
    try {
      const res = await fetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
      status = res.status
      if (opts.bytes && res.ok) bytes = new Uint8Array(await res.arrayBuffer())
      else {
        const text = await res.text()
        try {
          json = text ? JSON.parse(text) : undefined
        } catch {}
      }
    } catch (err) {
      status = 0
      error = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    }
    return { status, json, bytes, error, ms: performance.now() - started }
  }

  async refresh(session: Session) {
    const res = await this.once('POST', 'com.atproto.server.refreshSession', { session: { ...session, accessJwt: session.refreshJwt } })
    if (res.status !== 200) throw new Error(`refreshSession for ${session.handle} answered ${res.status} ${res.json?.error ?? ''}`)
    session.accessJwt = res.json.accessJwt
    session.refreshJwt = res.json.refreshJwt
  }
}

/** Runs `worker` from `concurrency` loops until the time is up, and returns how many rounds ran. */
export async function forDuration(seconds: number, concurrency: number, worker: (loop: number) => Promise<void>): Promise<number> {
  const deadline = performance.now() + seconds * 1000
  let rounds = 0
  await Promise.all(
    Array.from({ length: concurrency }, async (_, loop) => {
      while (performance.now() < deadline) {
        await worker(loop)
        rounds++
      }
    }),
  )
  return rounds
}

/** Runs `worker` over items with at most `concurrency` at a time. */
export async function pool<T>(items: T[], concurrency: number, worker: (item: T, i: number) => Promise<void>) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        await worker(items[i]!, i)
      }
    }),
  )
}
