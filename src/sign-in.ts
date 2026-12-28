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
  /** Headers every request of the sign-in carries, such as the X-Forwarded-For of a client address. */
  headers?: Record<string, string>
}

/**
 * What a sign-in module's default export receives: the same values steps name, grouped the same way, plus a fetch that
 * keeps cookies, takes paths or the server's public URLs and never follows redirects. It returns the callback URL the
 * server sends the browser back to.
 */
export type SignInModule = (o: {
  account: { handle: string; did: string; password: string }
  oauth: { issuer: string; clientId: string; requestUri: string; authorizeUrl: string; consent: 'accept' | 'reject' }
  fetch: (path: string, init?: RequestInit) => Promise<Response>
}) => Promise<string | URL>

const STEP_KEYS = ['get', 'post', 'form', 'json', 'headers', 'when']
const OAUTH_KEYS = ['sign-in']
const SIGN_IN_KEYS = ['steps', 'callback', 'module']

/** The names before every name started with where its value comes from. */
const RENAMED: Record<string, string> = {
  handle: 'account.handle',
  did: 'account.did',
  password: 'account.password',
  issuer: 'oauth.issuer',
  origin: 'oauth.issuer',
  client_id: 'oauth.client_id',
  request_uri: 'oauth.request_uri',
  authorize: 'oauth.authorize_url',
  consent: 'oauth.consent',
  redirect: 'response.location',
  'redirect.query': 'response.location.query',
}

/** Reads the oauth block of a .ditto.yml. sign-in holds steps and an optional callback, or the path of a module. */
export function parseSignIn(raw: unknown, source: string): SignInDef | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${source}: oauth must be a map with sign-in.`)
  const o = raw as Record<string, unknown>
  if (o.callback !== undefined) throw new Error(`${source}: oauth.callback is now oauth.sign-in.callback, beside the steps.`)
  // x- keys hold YAML anchors, as in reference-sign-in.yml.
  const unknown = Object.keys(o).filter((k) => !OAUTH_KEYS.includes(k) && !k.startsWith('x-'))
  if (unknown.length) throw new Error(`${source}: oauth has unknown keys ${unknown.join(', ')}. Use ${OAUTH_KEYS.join(', ')}.`)
  const def = o['sign-in']
  if (Array.isArray(def)) throw new Error(`${source}: oauth.sign-in takes steps under sign-in.steps.`)
  if (typeof def === 'string') throw new Error(`${source}: oauth.sign-in takes a module as sign-in.module.`)
  if (!def || typeof def !== 'object') throw new Error(`${source}: oauth.sign-in must be a map with steps, or with module.`)
  const d = def as Record<string, unknown>
  const bad = Object.keys(d).filter((k) => !SIGN_IN_KEYS.includes(k))
  if (bad.length) throw new Error(`${source}: oauth.sign-in has unknown keys ${bad.join(', ')}. Use ${SIGN_IN_KEYS.join(', ')}.`)
  if (d.module !== undefined) {
    if (d.steps !== undefined || d.callback !== undefined) throw new Error(`${source}: oauth.sign-in has a module, so it takes no steps or callback. A module returns the callback itself.`)
    if (typeof d.module !== 'string') throw new Error(`${source}: oauth.sign-in.module must be a path.`)
    return { module: d.module }
  }
  if (!Array.isArray(d.steps) || !d.steps.length) throw new Error(`${source}: oauth.sign-in.steps must be a list of steps.`)
  const steps = d.steps.map((s, i) => {
    const where = `${source}: oauth.sign-in step ${i + 1}`
    if (!s || typeof s !== 'object') throw new Error(`${where} must be a map.`)
    const bad = Object.keys(s).filter((k) => !STEP_KEYS.includes(k))
    if (bad.length) throw new Error(`${where} has unknown keys ${bad.join(', ')}. Use ${STEP_KEYS.join(', ')}.`)
    const step = s as SignInStep
    if ((step.get === undefined) === (step.post === undefined)) throw new Error(`${where} needs one of get or post.`)
    if (step.get !== undefined && (step.form || step.json !== undefined)) throw new Error(`${where}: a get has no body.`)
    if (step.form && step.json !== undefined) throw new Error(`${where} has both form and json. Use one.`)
    if (step.when && step.when !== 'accept' && step.when !== 'reject') throw new Error(`${where} has when "${step.when}". Use accept or reject.`)
    checkNames(step, where)
    return step
  })
  if (d.callback !== undefined && typeof d.callback !== 'string') throw new Error(`${source}: oauth.sign-in.callback must be a string.`)
  if (d.callback) checkNames(d.callback, `${source}: oauth.sign-in.callback`)
  return { steps, callback: d.callback as string | undefined }
}

const VAR = /\{([a-zA-Z_][\w.-]*)(\|[a-z]+)?\}/g
const NAME = /^(account\.(handle|did|password)|oauth\.(issuer|client_id|request_uri|authorize_url|consent)|response\.(location|location\.query|body\..+)|cookie\..+)$/

/** Refuses unknown names and filters when the file is read, naming the new spelling of an old one. */
function checkNames(v: unknown, where: string): void {
  if (Array.isArray(v)) return v.forEach((x) => checkNames(x, where))
  if (v && typeof v === 'object') return Object.values(v).forEach((x) => checkNames(x, where))
  if (typeof v !== 'string') return
  for (const [, name, filter] of v.matchAll(VAR)) {
    const old = RENAMED[name!] ?? (name!.startsWith('json.') ? `response.body.${name!.slice(5)}` : undefined)
    if (old) throw new Error(`${where}: {${name}} is now {${old}}.`)
    if (!NAME.test(name!)) throw new Error(`${where}: {${name}} is not a value. Names start with account., oauth., response. or cookie.`)
    if (filter === '|url') throw new Error(`${where}: |url is now |urlencode.`)
    if (filter && filter !== '|urlencode') throw new Error(`${where}: ${filter} is not a filter. Use |urlencode.`)
  }
}

export const REFERENCE_SIGN_IN = parseSignIn(Bun.YAML.parse(readFileSync(join(import.meta.dir, 'reference-sign-in.yml'), 'utf8')), 'reference-sign-in.yml')!

class Browser {
  private cookies = new Map<string, string>()
  constructor(
    private base: string,
    private extra: Record<string, string> = {},
  ) {}

  /** Takes a path or one of the server's public URLs. Either way the request goes to the PDS's own address. */
  fetch = async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, this.base)
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const headers = new Headers(init.headers)
    for (const [k, v] of Object.entries(this.extra)) headers.set(k, v)
    if (cookie) headers.set('cookie', cookie)
    const res = await fetch(new URL(url.pathname + url.search, this.base), { ...init, headers, redirect: 'manual' })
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

/** Signs in as the definition says and returns the callback URL. */
export async function signIn(def: SignInDef, input: SignInInput): Promise<URL> {
  const browser = new Browser(input.url, input.headers)
  const authorizeUrl = `${input.issuer}/oauth/authorize?${new URLSearchParams({ client_id: input.clientId, request_uri: input.requestUri })}`
  if ('module' in def) {
    const fn = await loadModule(def)
    const account = { handle: input.handle, did: input.did, password: input.password }
    const oauth = { issuer: input.issuer, clientId: input.clientId, requestUri: input.requestUri, authorizeUrl, consent: input.consent }
    return new URL(String(await fn({ account, oauth, fetch: browser.fetch })))
  }

  const fixed: Record<string, string> = {
    'account.handle': input.handle,
    'account.did': input.did,
    'account.password': input.password,
    'oauth.issuer': input.issuer,
    'oauth.client_id': input.clientId,
    'oauth.request_uri': input.requestUri,
    'oauth.authorize_url': authorizeUrl,
    'oauth.consent': input.consent,
  }
  // response. names the step just before. The cookie jar lasts the whole sign-in.
  let location: URL | undefined
  let body: unknown

  const lookup = (name: string): string | undefined => {
    if (name in fixed) return fixed[name]
    if (name === 'response.location') return location?.href
    if (name === 'response.location.query') return location?.search.slice(1)
    if (name.startsWith('cookie.')) return browser.cookie(name.slice(7))
    if (name.startsWith('response.body.')) {
      let v: any = body
      for (const key of name.slice(14).split('.')) v = v?.[key]
      return v === undefined || v === null ? undefined : typeof v === 'string' ? v : JSON.stringify(v)
    }
    return undefined
  }
  const fill = (s: string, where: string) =>
    s.replace(VAR, (_, name: string, filter?: string) => {
      const v = lookup(name)
      if (v === undefined) throw new Error(`${where}: {${name}} has no value here.${location ? ` The step before sent the browser to ${location.href}` : ''}`)
      return filter ? encodeURIComponent(v) : v
    })
  const deep = (v: unknown, where: string): unknown =>
    typeof v === 'string' ? fill(v, where) : Array.isArray(v) ? v.map((x) => deep(x, where)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, where)])) : v

  for (const [i, step] of def.steps.entries()) {
    if (step.when && step.when !== input.consent) continue
    const method = step.post !== undefined ? 'POST' : 'GET'
    const where = `Sign-in step ${i + 1}`
    const target = new URL(fill(step.post ?? step.get!, where), input.issuer)
    const headers = (deep(step.headers ?? {}, where) as Record<string, string>) ?? {}
    let payload: string | undefined
    if (step.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      payload = new URLSearchParams(deep(step.form, where) as Record<string, string>).toString()
    } else if (step.json !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(deep(step.json, where))
    }
    const res = await browser.fetch(target.pathname + target.search, { method, headers, body: payload })
    const text = await res.text()
    if (res.status >= 400) throw new Error(`${where} (${method} ${target.pathname}) answered ${res.status}: ${text.slice(0, 200)}`)
    const next = res.headers.get('location')
    location = next ? new URL(next, input.issuer) : undefined
    body = (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : undefined
  }

  const callback = def.callback ? fill(def.callback, 'oauth.sign-in.callback') : location?.href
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
