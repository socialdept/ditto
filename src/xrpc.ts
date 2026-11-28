// A raw XRPC client that records every call. It never throws on an error status, because sad paths are half of
// what ditto checks: the caller looks at status, error and body itself.

import type { Target } from './targets.ts'

export type Auth = { bearer: string } | { basic: [string, string] } | { header: string }

export type CallOptions = {
  query?: Record<string, string | number | boolean | string[] | undefined>
  body?: unknown
  /** Raw bytes for blob uploads and repo imports. */
  bytes?: { data: Uint8Array; type: string }
  /** A form body, as OAuth endpoints take. */
  form?: Record<string, string>
  auth?: Auth
  headers?: Record<string, string>
}

export type Response = {
  /** The XRPC method, or the path of a plain HTTP call such as /oauth/par. */
  nsid: string
  kind: 'query' | 'procedure'
  status: number
  contentType: string
  /** Parsed JSON body, or undefined when the body was empty or not JSON. */
  body?: any
  /** Raw bytes when the body was not JSON (CAR files, blobs). */
  bytes?: Uint8Array
  /** The error name from an XRPC error body. */
  error?: string
  message?: string
  headers: Record<string, string>
  ms: number
}

export class Xrpc {
  readonly calls: Response[] = []

  constructor(readonly target: Target) {}

  query(nsid: string, opts: CallOptions = {}) {
    return this.call('query', nsid, opts)
  }

  procedure(nsid: string, opts: CallOptions = {}) {
    return this.call('procedure', nsid, opts)
  }

  /** A plain HTTP call outside XRPC, such as an OAuth endpoint. Recorded under its path. */
  http(method: 'GET' | 'POST', path: string, opts: CallOptions = {}) {
    return this.call(method === 'GET' ? 'query' : 'procedure', path, opts, path)
  }

  private async call(kind: Response['kind'], nsid: string, opts: CallOptions, path = `/xrpc/${nsid}`): Promise<Response> {
    const url = new URL(path, this.target.url)
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v === undefined) continue
      if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, item)
      else url.searchParams.set(k, String(v))
    }

    const headers: Record<string, string> = { ...opts.headers }
    if (opts.auth && 'bearer' in opts.auth) headers.authorization = `Bearer ${opts.auth.bearer}`
    if (opts.auth && 'basic' in opts.auth) headers.authorization = `Basic ${btoa(opts.auth.basic.join(':'))}`
    if (opts.auth && 'header' in opts.auth) headers.authorization = opts.auth.header

    let body: RequestInit['body']
    if (opts.bytes) {
      headers['content-type'] = opts.bytes.type
      body = opts.bytes.data
    } else if (opts.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      body = new URLSearchParams(opts.form).toString()
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(opts.body)
    }

    const started = performance.now()
    const res = await fetch(url, { method: kind === 'query' ? 'GET' : 'POST', headers, body, redirect: 'manual' })
    const raw = new Uint8Array(await res.arrayBuffer())
    const ms = Math.round(performance.now() - started)

    const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim()
    const out: Response = { nsid, kind, status: res.status, contentType, headers: Object.fromEntries(res.headers), ms }
    if (contentType === 'application/json' || (raw.length && raw[0] === 0x7b)) {
      try {
        out.body = JSON.parse(new TextDecoder().decode(raw))
      } catch {
        out.bytes = raw
      }
    } else if (raw.length) {
      out.bytes = raw
    }
    if (res.status >= 400 && out.body && typeof out.body === 'object') {
      out.error = out.body.error
      // OAuth endpoints name the error the same way and describe it in error_description.
      out.message = out.body.message ?? out.body.error_description
    }
    this.calls.push(out)
    return out
  }
}
