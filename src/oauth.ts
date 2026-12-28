// An atproto OAuth client for scenarios: a loopback client with DPoP-bound tokens and PKCE, as a native app signs in.
// The protocol calls (PAR, token, revoke, resource calls) are recorded and compared. Signing in and consenting go
// through each server's own pages, which no spec describes, so the PDS declares how (see sign-in.ts). That part runs
// unrecorded and hands back the authorization code.

import { createHash } from 'node:crypto'
import type { Call, Context, Session } from './scenario.ts'
import { signIn } from './sign-in.ts'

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
/** quiet: leave the call out of the transcript, for calls sent at once that the scenario records in its own order. */
type Step = { label?: string; setup?: boolean; ignore?: string[]; quiet?: boolean }

/** The OAuth client for one target, holding its DPoP key and the nonces each server last gave. */
export class OAuth {
  readonly key: DpopKey
  issuer = ''
  /** The last DPoP proof sent, for replay checks. */
  lastProof = ''
  resource = ''
  /** Headers every call of this client carries, such as the X-Forwarded-For of a client address. */
  headers: Record<string, string> = {}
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

  /**
   * A second client on the same session, as another browser tab or a worker of the same app is: the same DPoP key and
   * server metadata, and the nonces this one has seen so far.
   */
  share() {
    const c = new OAuth(this.t, this.key)
    c.issuer = this.issuer
    c.resource = this.resource
    c.headers = { ...this.headers }
    c.nonces = new Map(this.nonces)
    return c
  }

  /** A form POST to an authorization server endpoint, with a DPoP proof, answering a nonce challenge once. */
  async post(path: string, form: Record<string, string>, step: Step = {}, proof: ProofOptions = {}): Promise<Call> {
    const send = async () => {
      const nonce = proof.nonce === false ? undefined : (proof.nonce ?? this.nonces.get('as'))
      const dpop = proof.proof ?? (await (proof.key ?? this.key).proof('POST', this.issuer + path, { nonce, iat: proof.iat ?? this.t.now(), jwk: proof.jwk }))
      this.lastProof = dpop
      const res = await this.t.http('POST', path, { form, headers: { ...this.headers, dpop }, quiet: true, label: step.label, setup: step.setup, ignore: step.ignore })
      if (res.headers['dpop-nonce']) this.nonces.set('as', res.headers['dpop-nonce'])
      return res
    }
    let res = await send()
    if (res.status === 400 && res.body?.error === 'use_dpop_nonce' && proof.nonce === undefined) res = await send()
    if (!step.quiet) this.t.keep(res)
    return res
  }

  /** An XRPC call with a DPoP-bound access token, answering a nonce challenge once. */
  async xrpc(kind: 'query' | 'procedure', nsid: string, accessToken: string, opts: Step & { body?: unknown; query?: Record<string, string>; bytes?: { data: Uint8Array; type: string } } = {}, proof: ProofOptions = {}) {
    const htm = kind === 'query' ? 'GET' : 'POST'
    const send = async () => {
      const nonce = proof.nonce === false ? undefined : (proof.nonce ?? this.nonces.get('rs'))
      const dpop = proof.proof ?? (await (proof.key ?? this.key).proof(htm, `${this.resource}/xrpc/${nsid}`, { nonce, accessToken, iat: proof.iat ?? this.t.now(), jwk: proof.jwk }))
      this.lastProof = dpop
      const res = await this.t[kind](nsid, { ...opts, auth: { header: `DPoP ${accessToken}` }, headers: { ...this.headers, dpop }, quiet: true })
      if (res.headers['dpop-nonce']) this.nonces.set('rs', res.headers['dpop-nonce'])
      return res
    }
    let res = await send()
    if (res.status === 401 && /use_dpop_nonce/.test(res.headers['www-authenticate'] ?? '') && proof.nonce === undefined) res = await send()
    if (!opts.quiet) this.t.keep(res)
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
    const def = this.t.target.signIn
    if (!def) throw new Error(`${this.t.target.name} declares no OAuth sign-in.`)
    const back = await signIn(def, { url: this.t.target.url, issuer: this.issuer, clientId: client, requestUri, handle: account.handle, did: account.did, password: account.password, consent, headers: this.headers })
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

/**
 * A confidential client: its metadata is served from an https stub, and it authenticates to the token endpoint with
 * private_key_jwt, a client assertion signed with a key its metadata publishes in `jwks`.
 */
export class ConfidentialClient {
  private constructor(
    private key: CryptoKeyPair,
    readonly jwk: Jwk,
    readonly base: string,
  ) {}

  static async create(base: string, kid = 'ditto-1') {
    const key = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const { kty, crv, x, y } = (await crypto.subtle.exportKey('jwk', key.publicKey)) as Jwk
    return new ConfidentialClient(key, { kty: kty!, crv: crv!, x: x!, y: y!, kid, alg: 'ES256', use: 'sig' }, base)
  }

  get clientId() {
    return `${this.base}/client-metadata.json`
  }

  get redirectUri() {
    return `${this.base}/cb`
  }

  metadata(scope = 'atproto transition:generic') {
    return {
      client_id: this.clientId,
      client_name: 'ditto confidential client',
      redirect_uris: [this.redirectUri],
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
      scope,
      application_type: 'web',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      dpop_bound_access_tokens: true,
      jwks: { keys: [this.jwk] },
    }
  }

  /** The form fields that authenticate one request. `with` signs with another client's key under this kid. */
  async assertion(aud: string, iat: number, opts: { jti?: string; with?: ConfidentialClient } = {}): Promise<Record<string, string>> {
    const header = { alg: 'ES256', typ: 'JWT', kid: this.jwk.kid }
    const payload = { iss: this.clientId, sub: this.clientId, aud, jti: opts.jti ?? random(16), iat, exp: iat + 60 }
    const input = `${json64(header)}.${json64(payload)}`
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (opts.with ?? this).key.privateKey, new TextEncoder().encode(input))
    return { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: `${input}.${b64url(sig)}` }
  }
}
