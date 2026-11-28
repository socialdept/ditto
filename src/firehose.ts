// A small subscribeRepos client. Each frame is two DAG-CBOR values: a header ({ op, t }) and a body. op 1 is a
// message of type t, op -1 an error ({ error, message }) after which the server closes the socket.

import { decodeAll } from '@atproto/lex-cbor'

export type Frame = {
  op: number
  /** The message type, such as #commit, #identity, #account, #sync or #info. */
  t?: string
  body: Record<string, any>
  at: number
}

export class Subscription {
  readonly frames: Frame[] = []
  closed = false
  closeCode?: number
  private waiters: (() => void)[] = []

  private constructor(private ws: WebSocket) {
    ws.binaryType = 'arraybuffer'
    ws.onmessage = (ev) => {
      try {
        const [header, body] = [...decodeAll(new Uint8Array(ev.data as ArrayBuffer))] as [{ op: number; t?: string }, Record<string, any>]
        this.frames.push({ op: header.op, t: header.t, body: body ?? {}, at: performance.now() })
      } catch (err) {
        this.frames.push({ op: -2, body: { error: 'UndecodableFrame', message: (err as Error).message }, at: performance.now() })
      }
      this.wake()
    }
    ws.onclose = (ev) => {
      this.closed = true
      this.closeCode = ev.code
      this.wake()
    }
  }

  static open(baseUrl: string, cursor?: number): Promise<Subscription> {
    const url = new URL('/xrpc/com.atproto.sync.subscribeRepos', baseUrl.replace(/^http/, 'ws'))
    if (cursor !== undefined) url.searchParams.set('cursor', String(cursor))
    const ws = new WebSocket(url)
    const sub = new Subscription(ws)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`subscribeRepos did not open within 5 s.`)), 5000)
      ws.onopen = () => {
        clearTimeout(timer)
        resolve(sub)
      }
      ws.onerror = () => {
        clearTimeout(timer)
        // An error frame and a close can arrive instead of an open, as with FutureCursor. That is a result, not a failure to connect.
        setTimeout(() => (sub.frames.length || sub.closed ? resolve(sub) : reject(new Error('subscribeRepos refused the connection.'))), 200)
      }
    })
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w()
  }

  /** Waits until the frames satisfy the condition, the socket closes, or the time runs out. Then waits `settle` ms more for stragglers. */
  async waitFor(condition: (frames: Frame[]) => boolean, { timeout = 8000, settle = 400 } = {}): Promise<boolean> {
    const deadline = performance.now() + timeout
    while (!condition(this.frames) && !this.closed && performance.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, deadline - performance.now()))
        this.waiters.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
    const met = condition(this.frames)
    if (met && settle) await Bun.sleep(settle)
    return met
  }

  close() {
    if (!this.closed) this.ws.close()
  }
}

/** The DID a frame is about: commit and sync bodies say repo, identity and account bodies say did. */
export const frameDid = (f: Frame): string | undefined => f.body.repo ?? f.body.did

export const framesFor = (frames: Frame[], dids: string[]) => frames.filter((f) => f.op !== 1 || dids.includes(frameDid(f) ?? ''))
