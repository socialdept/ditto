// OAuth sign-in, the part no spec describes: each server's own sign-in and consent pages. A PDS declares how to get
// through them in its .ditto.yml under oauth, as steps ditto plays like a browser, or as a TypeScript module when
// steps cannot express it. The reference's own sign-in is written as steps too, in reference-sign-in.yml.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type SignInStep = {
  get?: string
  post?: string
  /** A form body. */
  form?: Record<string, string>
  /** A JSON body. */
  json?: unknown
  headers?: Record<string, string>
  /** Only when the consent is accepted, or only when it is refused. */
  when?: 'accept' | 'reject'
}

export type SignInDef =
  | { steps: SignInStep[]; callback?: string }
  /** A module whose default export signs in. code is its source, read when the .ditto.yml is loaded. */
  | { module: string; code?: string }

export type SignInInput = {
  /** The PDS's own address, where requests go. */
  url: string
  issuer: string
  clientId: string
  requestUri: string
  handle: string
  did: string
  password: string
  consent: 'accept' | 'reject'
}

/**
 * What a sign-in module's default export receives: the input, plus a fetch that keeps cookies, takes paths on the PDS
 * and never follows redirects. It returns the callback URL the server sends the browser back to.
 */
export type SignInModule = (o: SignInInput & { fetch: (path: string, init?: RequestInit) => Promise<Response> }) => Promise<string | URL>

const STEP_KEYS = ['get', 'post', 'form', 'json', 'headers', 'when']
const OAUTH_KEYS = ['sign-in', 'callback']

/** Reads the oauth block of a .ditto.yml. sign-in is a list of steps, or the path of a module. */
export function parseSignIn(raw: unknown, source: string): SignInDef | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${source}: oauth must be a map with ${OAUTH_KEYS.join(' and ')}.`)
  const o = raw as Record<string, unknown>
  // x- keys hold YAML anchors, as in reference-sign-in.yml.
  const unknown = Object.keys(o).filter((k) => !OAUTH_KEYS.includes(k) && !k.startsWith('x-'))
  if (unknown.length) throw new Error(`${source}: oauth has unknown keys ${unknown.join(', ')}. Use ${OAUTH_KEYS.join(', ')}.`)
  const signIn = o['sign-in']
  if (typeof signIn === 'string') {
    if (o.callback !== undefined) throw new Error(`${source}: oauth.callback only goes with sign-in steps. A module returns the callback itself.`)
    return { module: signIn }
  }
  if (!Array.isArray(signIn) || !signIn.length) throw new Error(`${source}: oauth.sign-in must be a list of steps or the path of a module.`)
  const steps = signIn.map((s, i) => {
    const where = `${source}: oauth.sign-in step ${i + 1}`
    if (!s || typeof s !== 'object') throw new Error(`${where} must be a map.`)
    const bad = Object.keys(s).filter((k) => !STEP_KEYS.includes(k))
    if (bad.length) throw new Error(`${where} has unknown keys ${bad.join(', ')}. Use ${STEP_KEYS.join(', ')}.`)
    const step = s as SignInStep
    if ((step.get === undefined) === (step.post === undefined)) throw new Error(`${where} needs one of get or post.`)
    if (step.get !== undefined && (step.form || step.json !== undefined)) throw new Error(`${where}: a get has no body.`)
    if (step.form && step.json !== undefined) throw new Error(`${where} has both form and json. Use one.`)
    if (step.when && step.when !== 'accept' && step.when !== 'reject') throw new Error(`${where} has when "${step.when}". Use accept or reject.`)
    return step
  })
  if (o.callback !== undefined && typeof o.callback !== 'string') throw new Error(`${source}: oauth.callback must be a string.`)
  return { steps, callback: o.callback as string | undefined }
}

export const REFERENCE_SIGN_IN = parseSignIn(Bun.YAML.parse(readFileSync(join(import.meta.dir, 'reference-sign-in.yml'), 'utf8')), 'reference-sign-in.yml')!

class Browser {
  private cookies = new Map<string, string>()
  constructor(private base: string) {}

  fetch = async (path: string, init: RequestInit = {}) => {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const headers = new Headers(init.headers)
    if (cookie) headers.set('cookie', cookie)
    const res = await fetch(new URL(path, this.base), { ...init, headers, redirect: 'manual' })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair!.indexOf('=')
      if (i > 0) this.cookies.set(pair!.slice(0, i).trim(), pair!.slice(i + 1).trim())
    }
    return res
  }

  cookie(name: string) {
    return this.cookies.get(name)
  }
}

const VAR = /\{([a-zA-Z_][\w.-]*)(\|url)?\}/g

/** Signs in as the definition says and returns the callback URL. */
export async function signIn(def: SignInDef, input: SignInInput): Promise<URL> {
  const browser = new Browser(input.url)
  if ('module' in def) {
    const fn = await loadModule(def)
    return new URL(String(await fn({ ...input, fetch: browser.fetch })))
  }

  const authorize = `/oauth/authorize?${new URLSearchParams({ client_id: input.clientId, request_uri: input.requestUri })}`
  const fixed: Record<string, string> = {
    handle: input.handle,
    did: input.did,
    password: input.password,
    request_uri: input.requestUri,
    client_id: input.clientId,
    issuer: input.issuer,
    origin: new URL(input.issuer).origin,
    consent: input.consent,
    authorize,
  }
  let redirect: URL | undefined
  let json: unknown

  const lookup = (name: string): string | undefined => {
    if (name in fixed) return fixed[name]
    if (name === 'redirect') return redirect?.href
    if (name === 'redirect.query') return redirect?.search.slice(1)
    if (name.startsWith('cookie.')) return browser.cookie(name.slice(7))
    if (name.startsWith('json.')) {
      let v: any = json
      for (const key of name.slice(5).split('.')) v = v?.[key]
      return v === undefined || v === null ? undefined : typeof v === 'string' ? v : JSON.stringify(v)
    }
    return undefined
  }
  const fill = (s: string, where: string) =>
    s.replace(VAR, (_, name: string, url?: string) => {
      const v = lookup(name)
      if (v === undefined) throw new Error(`${where}: {${name}} has no value here.`)
      return url ? encodeURIComponent(v) : v
    })
  const deep = (v: unknown, where: string): unknown =>
    typeof v === 'string' ? fill(v, where) : Array.isArray(v) ? v.map((x) => deep(x, where)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, where)])) : v

  for (const [i, step] of def.steps.entries()) {
    if (step.when && step.when !== input.consent) continue
    const method = step.post !== undefined ? 'POST' : 'GET'
    const where = `Sign-in step ${i + 1}`
    // Steps name paths or the server's public URLs. Either way the request goes to the PDS's own address.
    const target = new URL(fill(step.post ?? step.get!, where), input.issuer)
    const headers: Record<string, string> = (deep(step.headers ?? {}, where) as Record<string, string>) ?? {}
    let body: string | undefined
    if (step.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      body = new URLSearchParams(deep(step.form, where) as Record<string, string>).toString()
    } else if (step.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(deep(step.json, where))
    }
    const res = await browser.fetch(target.pathname + target.search, { method, headers, body })
    const text = await res.text()
    if (res.status >= 400) throw new Error(`${where} (${method} ${target.pathname}) answered ${res.status}: ${text.slice(0, 200)}`)
    const location = res.headers.get('location')
    if (location) redirect = new URL(location, input.issuer)
    json = (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : undefined
  }

  const callback = def.callback ? fill(def.callback, 'oauth.callback') : redirect?.href
  if (!callback) throw new Error('The sign-in steps end without a redirect, and name no callback.')
  return new URL(callback)
}

/** Imports a sign-in module from its source, written under reports/, which the run's container also sees. */
async function loadModule(def: { module: string; code?: string }): Promise<SignInModule> {
  if (!def.code) throw new Error(`The sign-in module ${def.module} was not read.`)
  const dir = join(import.meta.dir, '..', 'reports', '.sign-in')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${createHash('sha256').update(def.code).digest('hex').slice(0, 16)}.ts`)
  await Bun.write(path, def.code)
  const mod = await import(path)
  if (typeof mod.default !== 'function') throw new Error(`The sign-in module ${def.module} has no default export function.`)
  return mod.default
}
