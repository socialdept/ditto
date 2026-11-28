// An atproto OAuth client for scenarios: a loopback client with DPoP-bound tokens and PKCE, as a native app signs in.
// The protocol calls (PAR, token, revoke, resource calls) are recorded and compared. Signing in and consenting go
// through each server's own pages, which no spec describes, so a sign-in driver per implementation does that part
// unrecorded and hands back the authorization code.

import { createHash } from 'node:crypto'
import type { Call, Context, Session } from './scenario.ts'
import type { Target } from './targets.ts'

type Jwk = Record<string, string>

export const REDIRECT_URI = 'http://127.0.0.1/callback'
export const SCOPE = 'atproto transition:generic transition:email'
export const clientId = (scope = SCOPE) => `http://localhost?redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=${encodeURIComponent(scope)}`

const b64url = (bytes: Uint8Array | ArrayBuffer) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64url')
const json64 = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)))
export const random = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)))
export const challenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

/** A DPoP key, as every OAuth session binds its tokens to one. */
export class DpopKey {
  private constructor(
    private key: CryptoKeyPair,
    readonly jwk: Jwk,
  ) {}

  static async create() {
    const key = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const { kty, crv, x, y } = (await crypto.subtle.exportKey('jwk', key.publicKey)) as Jwk
    return new DpopKey(key, { kty: kty!, crv: crv!, x: x!, y: y! })
  }

  async proof(htm: string, htu: string, opts: { nonce?: string; accessToken?: string; iat?: number; jwk?: Jwk } = {}) {
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: opts.jwk ?? this.jwk }
    const payload: Record<string, unknown> = { jti: random(16), htm, htu, iat: opts.iat ?? Math.floor(Date.now() / 1000) }
    if (opts.nonce) payload.nonce = opts.nonce
    if (opts.accessToken) payload.ath = challenge(opts.accessToken)
    const input = `${json64(header)}.${json64(payload)}`
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.key.privateKey, new TextEncoder().encode(input))
    return `${input}.${b64url(sig)}`
  }
}

export type Tokens = { access_token: string; refresh_token?: string; token_type: string; scope: string; sub: string; expires_in?: number }
export type Authorized = { code?: string; state?: string; iss?: string; error?: string }
/** proof: send this exact proof, such as one already used. */
type ProofOptions = { nonce?: string | false; iat?: number; jwk?: Jwk; key?: DpopKey; proof?: string }
type Step = { label?: string; setup?: boolean; ignore?: string[] }

/** The OAuth client for one target, holding its DPoP key and the nonces each server last gave. */
export class OAuth {
  readonly key: DpopKey
  issuer = ''
  /** The last DPoP proof sent, for replay checks. */
  lastProof = ''
  resource = ''
  private nonces = new Map<string, string>()

  private constructor(
    private t: Context,
    key: DpopKey,
  ) {
    this.key = key
  }

  static async start(t: Context) {
    const c = new OAuth(t, await DpopKey.create())
    const resource = await t.http('GET', '/.well-known/oauth-protected-resource', { quiet: true })
    c.resource = resource.body?.resource ?? ''
    const server = await t.http('GET', '/.well-known/oauth-authorization-server', { quiet: true })
    c.issuer = server.body?.issuer ?? ''
    t.check(!!c.issuer && !!c.resource, 'The server publishes no OAuth metadata.')
    return c
  }

  /** A form POST to an authorization server endpoint, with a DPoP proof, answering a nonce challenge once. */
  async post(path: string, form: Record<string, string>, step: Step = {}, proof: ProofOptions = {}): Promise<Call> {
    const send = async () => {
      const nonce = proof.nonce === false ? undefined : (proof.nonce ?? this.nonces.get('as'))
      const dpop = proof.proof ?? (await (proof.key ?? this.key).proof('POST', this.issuer + path, { nonce, iat: proof.iat, jwk: proof.jwk }))
      this.lastProof = dpop
      const res = await this.t.http('POST', path, { form, headers: { dpop }, quiet: true, label: step.label, setup: step.setup, ignore: step.ignore })
      if (res.headers['dpop-nonce']) this.nonces.set('as', res.headers['dpop-nonce'])
      return res
    }
    let res = await send()
    if (res.status === 400 && res.body?.error === 'use_dpop_nonce' && proof.nonce === undefined) res = await send()
    this.t.keep(res)
    return res
  }

  /** An XRPC call with a DPoP-bound access token, answering a nonce challenge once. */
  async xrpc(kind: 'query' | 'procedure', nsid: string, accessToken: string, opts: Step & { body?: unknown; query?: Record<string, string> } = {}, proof: ProofOptions = {}) {
    const htm = kind === 'query' ? 'GET' : 'POST'
    const send = async () => {
      const nonce = proof.nonce === false ? undefined : (proof.nonce ?? this.nonces.get('rs'))
      const dpop = proof.proof ?? (await (proof.key ?? this.key).proof(htm, `${this.resource}/xrpc/${nsid}`, { nonce, accessToken, iat: proof.iat, jwk: proof.jwk }))
      this.lastProof = dpop
      const res = await this.t[kind](nsid, { ...opts, auth: { header: `DPoP ${accessToken}` }, headers: { dpop }, quiet: true })
      if (res.headers['dpop-nonce']) this.nonces.set('rs', res.headers['dpop-nonce'])
      return res
    }
    let res = await send()
    if (res.status === 401 && /use_dpop_nonce/.test(res.headers['www-authenticate'] ?? '') && proof.nonce === undefined) res = await send()
    this.t.keep(res)
    return res
  }

  /** Pushes an authorization request and returns its call, with the PKCE verifier to redeem the code with. */
  async par(account: Session | undefined, overrides: Record<string, string | undefined> = {}, step: Step = {}, proof: ProofOptions = {}) {
    const verifier = random()
    const form: Record<string, string> = {
      client_id: clientId(),
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: SCOPE,
      state: 'ditto-state',
      code_challenge: challenge(verifier),
      code_challenge_method: 'S256',
      ...(account ? { login_hint: account.handle } : {}),
    }
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete form[k]
      else form[k] = v
    }
    const res = await this.post('/oauth/par', form, { label: 'PAR', ...step }, proof)
    return { res, verifier, requestUri: res.body?.request_uri as string | undefined, clientId: form.client_id! }
  }

  /** Signs in and consents through the server's own pages, unrecorded, and returns where it sends the browser back to. */
  async authorize(account: Session, requestUri: string, client = clientId(), consent: 'accept' | 'reject' = 'accept'): Promise<Authorized> {
    const driver = SIGN_IN[this.t.target.oauthSignIn ?? '']
    if (!driver) throw new Error(`${this.t.target.name} names no OAuth sign-in driver.`)
    const back = await driver({ target: this.t.target, issuer: this.issuer, clientId: client, requestUri, account, consent })
    return { code: back.searchParams.get('code') ?? undefined, state: back.searchParams.get('state') ?? undefined, iss: back.searchParams.get('iss') ?? undefined, error: back.searchParams.get('error') ?? undefined }
  }

  async token(form: Record<string, string>, step: Step = {}, proof: ProofOptions = {}) {
    return this.post('/oauth/token', { client_id: clientId(), ...form }, { label: 'token', ...step }, proof)
  }

  /** The whole sign-in, from PAR to tokens. */
  async signIn(account: Session, step: Step = { setup: true }) {
    const { verifier, requestUri } = await this.par(account, {}, step)
    this.t.check(!!requestUri, 'PAR gave no request_uri.')
    const back = await this.authorize(account, requestUri!)
    this.t.check(!!back.code, `Signing in came back without a code${back.error ? `: ${back.error}` : ''}.`)
    const res = this.t.ok(await this.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI }, step))
    return { tokens: res.body as Tokens, back }
  }
}

// Sign-in drivers. Each walks one implementation's sign-in and consent pages the way a browser would.

type SignIn = (o: { target: Target; issuer: string; clientId: string; requestUri: string; account: Session; consent: 'accept' | 'reject' }) => Promise<URL>

class Browser {
  private cookies = new Map<string, string>()
  constructor(private base: string) {}

  async fetch(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(new URL(path, this.base), { ...init, redirect: 'manual', headers: { ...init.headers, ...(cookie ? { cookie } : {}) } })
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair!.indexOf('=')
      this.cookies.set(pair!.slice(0, i).trim(), pair!.slice(i + 1).trim())
    }
    return res
  }

  cookie(name: string) {
    return this.cookies.get(name)
  }
}

/** Where a redirect points, read against the issuer, since the server names its public address. */
const location = (res: Response, issuer: string) => {
  const to = res.headers.get('location')
  if (!to) throw new Error(`Expected a redirect, got ${res.status}.`)
  return new URL(to, issuer)
}
const local = (url: URL) => url.pathname + url.search

/** @atproto/oauth-provider, the reference PDS's sign-in: a page whose script calls a JSON API on the same origin. */
const atprotoProvider: SignIn = async ({ target, issuer, clientId, requestUri, account, consent }) => {
  const browser = new Browser(target.url)
  const page = `/oauth/authorize?${new URLSearchParams({ client_id: clientId, request_uri: requestUri })}`
  const res = await browser.fetch(page, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none', 'sec-fetch-dest': 'document' } })
  if (res.status !== 200) throw new Error(`The authorize page answered ${res.status}.`)
  const api = async (endpoint: string, body: unknown) => {
    const r = await browser.fetch(`/@atproto/oauth-provider/~api${endpoint}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        origin: new URL(issuer).origin,
        referer: issuer + page,
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-csrf-token': browser.cookie('csrf-token') ?? '',
      },
    })
    const json = (await r.json().catch(() => ({}))) as any
    if (r.status >= 400) throw new Error(`${endpoint} answered ${r.status}: ${json.error_description ?? json.error ?? ''}`)
    return json
  }
  const { account: signedIn } = await api('/sign-in', { locale: 'en', username: account.handle, password: account.password, remember: true })
  const { url } = consent === 'accept' ? await api('/consent', { did: signedIn.did }) : await api('/reject', {})
  // The redirect page carries the parameters it sends the browser back with.
  const redirect = new URL(url)
  const back = new URL(redirect.searchParams.get('redirect_uri') ?? REDIRECT_URI)
  for (const [k, v] of redirect.searchParams) if (k !== 'redirect_uri' && k !== 'redirect_mode') back.searchParams.set(k, v)
  return back
}

/** Cocoon's server-rendered sign-in and consent forms. */
const cocoon: SignIn = async ({ target, issuer, clientId, requestUri, account, consent }) => {
  const browser = new Browser(target.url)
  const form = (body: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(body).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  const query = new URLSearchParams({ client_id: clientId, request_uri: requestUri })
  let res = await browser.fetch(`/oauth/authorize?${query}`)
  if (res.status === 303 || res.status === 302) {
    const signin = location(res, issuer)
    res = await browser.fetch(local(signin), form({ username: account.handle, password: account.password, query_params: signin.searchParams.toString() }))
    res = await browser.fetch(local(location(res, issuer)))
  }
  if (res.status !== 200) throw new Error(`The consent page answered ${res.status}.`)
  res = await browser.fetch('/oauth/authorize', form({ request_uri: requestUri, accept_or_reject: consent }))
  return location(res, issuer)
}

export const SIGN_IN: Record<string, SignIn> = { 'atproto-oauth-provider': atprotoProvider, cocoon }
