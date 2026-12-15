// Scenarios and the context they run with. A scenario states what the protocol expects. It runs against the
// reference first: if the reference disagrees with the scenario, the scenario is wrong, not the reference.

import { Secp256k1Keypair } from '@atproto/crypto'
import { lexToJson } from '@atproto/lexicon'
import { DEFAULT_CODES } from './expectations.ts'
import { messages } from './mail.ts'
import { readCar } from '@atproto/repo'
import { Subscription, framesFor, type Frame } from './firehose.ts'
import { Random } from './random.ts'
import { operate, type OperatorAction } from './operator.ts'
import { FirehoseVerifier } from './verify-firehose.ts'
import { checkFrame, checkResponse, type LexiconProblem } from './lexicon.ts'
import type { Target } from './targets.ts'
import { Xrpc, type CallOptions, type HttpMethod, type Response } from './xrpc.ts'

export type Kind = 'happy' | 'sad'
/** What a partner's handles carry for the target they belong to, such as -9m. */
export const ownerSuffix = (target: string) => `-${(BigInt(Bun.hash(target)) % 1296n).toString(36).padStart(2, '0')}`

/** The domain of a target's test addresses. */
export const emailDomain = (target: string) => `${target}.ditto-mail.test`

/** How long ditto waits after moving a clock. A PDS reading its clock file on a timer must read it at least this often. */
export const CLOCK_SETTLE_MS = 100

export type Need = 'admin' | 'plc' | 'mail' | 'partner' | 'oauth' | 'stubs' | 'clock' | 'tls' | 'relay' | 'ozone' | 'reports' | 'appview' | 'dns' | 'ratelimits' | 'restart' | 'backup'

export type Scenario = {
  /** Stable id used by .ditto.yml, the suite name plus a slug of the title unless given. */
  id: string
  suite: string
  title: string
  kind: Kind
  needs?: Need[]
  /**
   * Runs after the others, one at a time and on one target at a time, for a scenario that changes something they all
   * share, such as a run service's key.
   */
  alone?: boolean
  run: (t: Context) => Promise<void>
}

export type Suite = { name: string; scenarios: Scenario[] }

type Body = Omit<Scenario, 'suite' | 'kind' | 'title' | 'id'> & { id?: string }
type Def = { title: string; kind: Kind } & Body

export const happy = (title: string, run: Scenario['run'], opts: Omit<Body, 'run'> = {}): Def => ({ title, kind: 'happy', run, ...opts })
export const sad = (title: string, run: Scenario['run'], opts: Omit<Body, 'run'> = {}): Def => ({ title, kind: 'sad', run, ...opts })

export function suite(name: string, defs: Def[]): Suite {
  return { name, scenarios: defs.map((d) => ({ ...d, suite: name, id: `${name}.${d.id ?? slug(d.title)}` })) }
}

export const slug = (title: string) =>
  title
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

export class ExpectationFailed extends Error {}

/**
 * A handle's name part, at most 8 characters. A longer name keeps its first 5 and 3 from a hash of the whole name, so
 * names that share their first 8 characters still get handles of their own.
 */
export function shortName(name: string): string {
  if (name.length <= 8) return name
  let h = 2166136261
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0
  return name.slice(0, 5) + h.toString(36).slice(-3).padStart(3, '0')
}

/** A stub service a scenario started with `t.stub()`: what it answers, and what it was sent. */
export class Stub {
  readonly id: string
  readonly did: string
  /** The address the PDS reaches the stub at. XRPC calls go to {url}/xrpc/{nsid}, files to {url}/{path}. */
  readonly url: string
  /** The hex secp256k1 key behind the DID's #atproto method, for signing as the stub's DID. rotateKey changes it. */
  signingKey: string
  /**
   * The stub's files on https without a port, https://clients.ditto.internal/<id>, for an OAuth client_id. Set only when the
   * stubs serve https.
   */
  readonly httpsUrl?: string
  /** The hex secp256k1 key behind the DID's #atproto_label method, which only the moderation service has. */
  readonly labelKey?: string

  constructor(
    private base: string,
    info: { id: string; did: string; url: string; signingKey: string; labelKey?: string; httpsUrl?: string },
  ) {
    this.id = info.id
    this.did = info.did
    this.url = info.url
    this.signingKey = info.signingKey
    this.labelKey = info.labelKey
    this.httpsUrl = info.httpsUrl
  }

  /**
   * A service auth token from the stub's DID, signed with its #atproto key as a PDS would issue one for an account, or
   * with `signingKey` in its place to forge one. `iss` replaces the stub's DID as the issuer, such as
   * `<did>#atproto_labeler`. A null `lxm` leaves the claim out.
   */
  async serviceAuth(aud: string, lxm: string | null, opts: { expiresInSec?: number; signingKey?: string; iss?: string } = {}): Promise<string> {
    const expiresInSec = opts.expiresInSec ?? 60
    const key = await Secp256k1Keypair.import(opts.signingKey ?? this.signingKey)
    const now = Math.floor(Date.now() / 1000)
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const input = `${part({ typ: 'JWT', alg: 'ES256K' })}.${part({ iss: opts.iss ?? this.did, aud, ...(lxm === null ? {} : { lxm }), iat: now, exp: now + expiresInSec, jti: crypto.randomUUID() })}`
    return `${input}.${Buffer.from(await key.sign(new TextEncoder().encode(input))).toString('base64url')}`
  }

  /**
   * Gives a run service a new #atproto key in its did:web document, and signs with it from then on. The old key no
   * longer verifies. Every scenario shares a run service, so a scenario that rotates one runs `alone`.
   */
  async rotateKey(): Promise<void> {
    const info = (await this.control('/rotate', { method: 'POST' })) as { signingKey: string }
    this.signingKey = info.signingKey
  }

  private async control(path: string, init?: RequestInit) {
    const res = await fetch(`${this.base}/_stubs/${this.id}${path}`, { ...init, headers: { 'content-type': 'application/json' } })
    if (!res.ok) throw new ExpectationFailed(`The stub service answered ${res.status} to ${path}: ${await res.text()}`)
    return res.json()
  }

  /**
   * Sets what the stub answers to one method, with response headers if given. Without it, a method answers 200 with {},
   * or for a run service, what the real service holding no data would.
   */
  respond(nsid: string, answer: { status?: number; body?: unknown; delayMs?: number; headers?: Record<string, string> }) {
    return this.control('/respond', { method: 'PUT', body: JSON.stringify({ nsid, ...answer }) })
  }

  /**
   * Writes a record to the stub's own repo, signed with its DID's key. The stub then answers com.atproto.sync.getRecord
   * for it with a proof, as a PDS hosting the DID would. Give the stub an atproto_pds service at "{url}" so its DID
   * document points there.
   */
  putRecord(collection: string, rkey: string, record: Record<string, unknown>) {
    return this.control('/records', { method: 'PUT', body: JSON.stringify({ collection, rkey, record }) })
  }

  /** Serves JSON files under the stub's URL, such as OAuth client metadata and its JWKS. */
  serve(files: Record<string, unknown>) {
    return this.control('/files', { method: 'PUT', body: JSON.stringify(files) })
  }

  /**
   * Every XRPC call the stub has received, oldest first, optionally only one method's. A run service is shared by every
   * scenario running at once, so read its calls with `iss`, the account whose service auth token the call carries.
   */
  async calls(nsid?: string, opts: { iss?: string } = {}): Promise<StubCall[]> {
    const { calls } = (await this.control('/calls')) as { calls: StubCall[] }
    return calls.filter((c) => (!nsid || c.nsid === nsid) && (!opts.iss || tokenIssuer(c) === opts.iss))
  }

  /**
   * Waits until the stub has received at least `count` calls to `nsid`, for calls a PDS makes in the background, and
   * returns them. After `timeoutMs` it returns what arrived, so the scenario's own check reports the shortfall.
   */
  async waitFor(nsid: string, count = 1, timeoutMs = 10_000, opts: { iss?: string } = {}): Promise<StubCall[]> {
    const until = Date.now() + timeoutMs
    for (;;) {
      const calls = await this.calls(nsid, opts)
      if (calls.length >= count || Date.now() >= until) return calls
      await Bun.sleep(100)
    }
  }
}

export type StubCall = { nsid: string; method: string; query: Record<string, string>; headers: Record<string, string>; body: unknown; at: string }

/** The iss of the bearer token a call carries, without checking its signature, or undefined. */
export function tokenIssuer(call: StubCall): string | undefined {
  return tokenClaims(call)?.iss as string | undefined
}

/** The claims of the bearer token a stub call carried, such as a service auth token's iss, aud and lxm. */
export function tokenClaims(call: StubCall): Record<string, unknown> | undefined {
  const jwt = /^Bearer (.+)$/.exec(call.headers.authorization ?? '')?.[1]
  try {
    return JSON.parse(Buffer.from(jwt?.split('.')[1] ?? '', 'base64url').toString())
  } catch {
    return undefined
  }
}

/** A run service the stubs start once, with a fixed name and did:web: relay, ozone, reports or appview.ditto.test. */
export type RunService = 'relay' | 'ozone' | 'reports' | 'appview'

/** Thrown by `skip`: the scenario cannot run on this target, for the reason given. */
export class ScenarioSkipped extends Error {}

export type Session = { did: string; handle: string; email: string; password: string; accessJwt: string; refreshJwt: string }

export type Call = Response & { label: string; ignore?: string[]; setup?: boolean; lexicon?: LexiconProblem }

/** setup: a step the scenario only depends on. Only its status and error are compared, its body is another suite's job. */
/** quiet: not recorded at all, for calls whose count depends on the server's data, such as paging to the end. */
type StepOptions = CallOptions & { label?: string; ignore?: string[]; setup?: boolean; quiet?: boolean }

export class Context {
  readonly calls: Call[]
  private subscriptions: Subscription[] = []
  /** The accounts createAccount made, whose frames verifyStreams checks. */
  private accounts: string[] = []
  private xrpc: Xrpc
  private partnerContext?: Context
  /** Values from the run's seed for this scenario, the same on every target. The runner sets it. */
  random: Random

  /**
   * @param tag Short text unique to this run and scenario, shared by every target, so names line up in the diff.
   * @param partnerTarget A second reference PDS, for scenarios that need two PDSes.
   * @param owner Set on a partner's context: the context whose transcript its calls join.
   */
  constructor(
    readonly target: Target,
    readonly tag: string,
    private partnerTarget?: Target,
    private owner?: Context,
  ) {
    this.xrpc = new Xrpc(target)
    this.calls = owner?.calls ?? []
    this.random = owner?.random ?? new Random(tag)
  }

  /**
   * The partner PDS, a second reference PDS. Its calls join this transcript as setup steps labelled "partner ...":
   * only their status and error are compared, so a target whose token or data the partner refuses still fails.
   */
  get partner(): Context {
    if (!this.partnerTarget) throw new ExpectationFailed('No partner PDS is configured.')
    this.partnerContext ??= new Context(this.partnerTarget, this.tag, undefined, this)
    return this.partnerContext
  }

  // Time

  /** The target's time in Unix seconds, ahead of ditto's own by however far the scenarios have moved its clock. */
  now() {
    return Math.floor(Date.now() / 1000) + (this.target.clockOffset ?? 0)
  }

  /**
   * Moves the target's clock forward, for scenarios with `needs: ['clock']`. The runner gives those scenarios the
   * targets to themselves, one at a time after every other scenario, and never moves a clock back.
   */
  async advanceClock(seconds: number) {
    const file = this.target.clock
    if (!file) throw new Error(`${this.target.name} has no clock to move.`)
    this.target.clockOffset = (this.target.clockOffset ?? 0) + seconds
    await Bun.write(file, `+${this.target.clockOffset}\n`)
    // A PDS that reads the file on a timer, rather than on every call, has this long to see the new offset.
    await Bun.sleep(CLOCK_SETTLE_MS)
  }

  // Operator actions

  /**
   * Restarts the PDS, or with 'backup', backs it up, empties its data and restores the backup, for scenarios with
   * `needs: ['restart']` or `needs: ['backup']`, which run alone. Returns once the PDS answers its health check again.
   * Open subscriptions end with the old process.
   */
  async operate(action: OperatorAction) {
    const op = this.target.operator
    if (!op) throw new Error(`${this.target.name} has no operator to ${action} it.`)
    if (action === 'backup' && !op.backup) throw new Error(`${this.target.name} cannot be backed up.`)
    const answer = await operate(op, this.target.url, action)
    if (!answer.ok) throw new Error(`The ${action} of ${this.target.name} failed: ${answer.error}\n${answer.steps.join('\n')}`)
  }

  // Names

  /** A handle unique to this run, the same local part on every target. */
  handle(name: string) {
    // Every target's run shares the partner, so a partner's names also carry a short code for the target they belong to.
    // Two characters, since the reference PDS refuses a first label over 18.
    const owner = this.owner ? ownerSuffix(this.owner.target.name) : ''
    return `${shortName(name)}${this.tag}${owner}.${this.target.handleDomain}`.toLowerCase()
  }

  email(name: string) {
    // Each target has its own domain: targets can share one mail catcher, and a code must reach only its own account.
    return `${name}-${this.tag}@${emailDomain((this.owner ?? this).target.name)}`
  }

  password(name: string) {
    return `pw-${name}-${this.tag}`
  }

  // Calls

  query(nsid: string, opts: StepOptions = {}) {
    return this.record(this.xrpc.query(nsid, opts), opts)
  }

  procedure(nsid: string, opts: StepOptions = {}) {
    return this.record(this.xrpc.procedure(nsid, opts), opts)
  }

  /** A plain HTTP call outside XRPC, such as an OAuth endpoint, recorded and compared under its path. */
  http(method: HttpMethod, path: string, opts: StepOptions = {}) {
    return this.record(this.xrpc.http(method, path, opts), opts, false)
  }

  /** Records a call made quietly, once it turns out to belong in the transcript. */
  keep(call: Call) {
    this.calls.push(call)
  }

  private async record(pending: Promise<Response>, opts: StepOptions, lexicon = true): Promise<Call> {
    const res = await pending
    const label = opts.label ?? res.nsid
    const call: Call = { ...res, label: this.owner ? `partner ${label}` : label, ignore: opts.ignore, setup: opts.setup || !!this.owner, lexicon: lexicon ? checkResponse(res) : undefined }
    if (!opts.quiet) this.calls.push(call)
    return call
  }

  /** The ids of the codes already sent to an address, so mailCode() takes only a newer one. Call before the request. */
  async mailMark(address: string): Promise<Set<string>> {
    return new Set((await this.codes(address)).map((c) => c.id))
  }

  /**
   * Waits for a new emailed code to an address, one not in the mark, whose subject matches. Catchers take a few seconds
   * to show a message, so this polls for up to 60 s.
   */
  async mailCode(address: string, mark: Set<string>, subject: RegExp): Promise<string> {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      const fresh = (codes: { id: string; code: string; subject: string }[]) => codes.find((c) => !mark.has(c.id) && subject.test(c.subject))
      if (fresh(await this.codes(address))) {
        // Another mail to the same address, such as a sign-up email sent late, can land first. Settle, then take the newest.
        await Bun.sleep(1500)
        return fresh(await this.codes(address))!.code
      }
      await Bun.sleep(500)
    }
    throw new ExpectationFailed(`No email matching ${subject} reached ${address} within 60 s.`)
  }

  /**
   * The codes in the latest messages to an address. Each target reads them in its own format: the reference PDS's by
   * default, or the patterns in the candidate's .ditto.yml under mail.codes.
   */
  private async codes(address: string): Promise<{ id: string; code: string; subject: string }[]> {
    if (!this.target.mail) throw new ExpectationFailed(`${this.target.name} has no mail catcher configured.`)
    const patterns = (this.target.expectationSet?.codes ?? DEFAULT_CODES).map((p) => new RegExp(p))
    const list = await messages(this.target.mailKind ?? 'mailpit', this.target.mail, address).catch((err: Error) => {
      throw new ExpectationFailed(err.message)
    })
    return list.flatMap((m) => {
      const code = patterns.map((p) => m.text.match(p)?.[0]).find(Boolean)
      return code ? [{ id: m.id, code, subject: m.subject }] : []
    })
  }

  /** The DID's atproto signing key from the PLC directory, as a did:key. Not recorded: it is not a call to the PDS. */
  async signingKey(did: string): Promise<string> {
    const key = (await this.plcData(did)).verificationMethods?.atproto
    if (!key) throw new ExpectationFailed(`${did} has no atproto signing key in the PLC directory.`)
    return key
  }

  /**
   * Every #atproto key the DID has had in the PLC directory, newest first, so commits signed before a rotation still
   * verify. Empty when the directory has no log for it.
   */
  async signingKeys(did: string): Promise<string[]> {
    if (!this.target.plc) return []
    const res = await fetch(`${this.target.plc}/${did}/log/audit`)
    if (!res.ok) return []
    const log = (await res.json()) as { operation: { verificationMethods?: { atproto?: string }; signingKey?: string } }[]
    const keys = log.map((e) => e.operation.verificationMethods?.atproto ?? e.operation.signingKey).filter((k): k is string => !!k)
    return [...new Set(keys.reverse())]
  }

  /** The DID's current state in the PLC directory. Not recorded: it is not a call to the PDS. */
  async plcData(did: string): Promise<{ rotationKeys?: string[]; verificationMethods?: { atproto?: string; atproto_kem?: string }; alsoKnownAs?: string[]; services?: Record<string, { endpoint: string }> }> {
    if (!this.target.plc) throw new ExpectationFailed(`${this.target.name} has no PLC directory configured.`)
    const res = await fetch(`${this.target.plc}/${did}/data`)
    if (!res.ok) throw new ExpectationFailed(`The PLC directory has no ${did} (${res.status}).`)
    return (await res.json()) as never
  }

  // Firehose

  /** Opens subscribeRepos on this target, live from now or from a cursor. Closed when the scenario ends. */
  async subscribe(cursor?: number): Promise<Subscription> {
    const sub = await Subscription.open(this.target.url, cursor)
    this.subscriptions.push(sub)
    return sub
  }

  /** Adds frames to the transcript, one entry each, so the order, types and bodies are compared with the reference. */
  async recordFrames(label: string, frames: Frame[]) {
    for (const f of frames) {
      const body = { ...f.body }
      // The CAR is compared by what it holds, not its bytes, which differ by block order.
      if (body.blocks instanceof Uint8Array) {
        const { blocks } = await readCar(body.blocks).catch(() => ({ blocks: undefined }))
        const cids: string[] = []
        blocks?.forEach((_: unknown, cid: { toString(): string }) => cids.push(cid.toString()))
        body.blocks = { count: cids.length }
      }
      const error = f.op === 1 ? undefined : String(f.body.error ?? 'Error')
      this.calls.push({
        nsid: 'com.atproto.sync.subscribeRepos',
        kind: 'query',
        status: f.op === 1 ? 200 : 400,
        contentType: 'application/vnd.ipld.dag-cbor',
        body: f.op === 1 ? { $type: f.t, ...(lexToJson(body as never) as object) } : undefined,
        error,
        message: f.op === 1 ? undefined : f.body.message,
        headers: {},
        ms: 0,
        label: `${label} ${f.t ?? error}`,
        lexicon: f.op === 1 ? checkFrame(f.t, f.body) : undefined,
      })
    }
  }

  /**
   * Checks what every subscription the scenario opened received for the accounts it made, the way a relay checks a
   * firehose (src/verify-firehose.ts). Called after a scenario passes, so any scenario that reads the firehose also
   * checks its commits. Each subscription gets a verifier of its own, since a replay repeats events a live one saw.
   */
  async verifyStreams() {
    if (!this.target.plc || !this.accounts.length || !this.subscriptions.length) return
    const keys = new Map<string, Promise<string[]>>()
    const keyFor = (did: string) => {
      if (!keys.has(did)) keys.set(did, this.signingKeys(did))
      return keys.get(did)!
    }
    const problems: string[] = []
    for (const sub of this.subscriptions) {
      const verifier = new FirehoseVerifier(keyFor, () => this.now() * 1000)
      for (const p of await verifier.checkAll(framesFor(sub.frames, this.accounts).filter((f) => f.op === 1))) problems.push(`${p.t} at seq ${p.seq}: ${p.error}`)
    }
    if (problems.length) throw new ExpectationFailed(`The firehose does not verify as a relay checks it.\n${[...new Set(problems)].join('\n')}`)
  }

  close() {
    for (const s of this.subscriptions) s.close()
  }

  admin(): CallOptions['auth'] {
    if (!this.target.adminPassword) throw new ExpectationFailed(`${this.target.name} has no admin password.`)
    return { basic: ['admin', this.target.adminPassword] }
  }

  // Expectations

  ok(res: Call, why = ''): Call {
    if (res.status < 200 || res.status >= 300) {
      throw new ExpectationFailed(`${res.label}: expected success${why ? ` (${why})` : ''}, got ${res.status} ${res.error ?? ''} ${res.message ?? ''}`.trim())
    }
    return res
  }

  fails(res: Call, status: number, error?: string): Call {
    if (res.status !== status || (error && res.error !== error)) {
      throw new ExpectationFailed(`${res.label}: expected ${status}${error ? ` ${error}` : ''}, got ${res.status} ${res.error ?? ''} ${res.message ?? ''}`.trim())
    }
    return res
  }

  check(condition: unknown, message: string) {
    if (!condition) throw new ExpectationFailed(message)
  }

  /**
   * Starts a stub service with its own did:plc, for a PDS to call out to. Services name their endpoint as "{url}" to
   * point at the stub, for example { atproto_space_syncer: { type: 'AtprotoSpaceSyncer', endpoint: '{url}' } }.
   */
  async stub(services: Record<string, { type: string; endpoint: string }> = {}): Promise<Stub> {
    const base = this.target.stubs
    if (!base) throw new ExpectationFailed(`${this.target.name} has no stub services configured.`)
    const res = await fetch(`${base}/_stubs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ services }) })
    if (!res.ok) throw new ExpectationFailed(`The stub service refused a new stub: ${res.status} ${await res.text()}`)
    return new Stub(base, (await res.json()) as ConstructorParameters<typeof Stub>[1])
  }

  /**
   * One of the run services, for scenarios that need it: the PDS is set up to call it, and a scenario reads what it was
   * sent or signs as its did:web. It is shared with every scenario running at once, so read its calls by `iss` and set
   * answers only for methods no other scenario calls.
   */
  async service(name: RunService): Promise<Stub> {
    const base = this.target.stubs
    if (!base) throw new ExpectationFailed(`${this.target.name} has no stub services configured.`)
    const res = await fetch(`${base}/_stubs/${name}/info`)
    if (!res.ok) throw new ExpectationFailed(`The stubs have no ${name} service, which needs the stubs to serve https: ${res.status} ${await res.text()}`)
    return new Stub(base, (await res.json()) as ConstructorParameters<typeof Stub>[1])
  }

  /**
   * Sets the TXT values of a name on the run's DNS server, which PDSes with the `dns` run service look names up on. The
   * server is shared by every scenario running at once, so use a name no other scenario uses. An empty list removes it.
   */
  async txt(name: string, values: string[]) {
    const base = this.target.stubs
    if (!base) throw new ExpectationFailed(`${this.target.name} has no stub services configured.`)
    const res = await fetch(`${base}/_stubs/dns`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, values }) })
    if (!res.ok) throw new ExpectationFailed(`The DNS server refused ${name}: ${res.status} ${await res.text()}`)
  }

  /**
   * Stops the scenario and reports it as skipped on this target, for something only the run can find out, such as a
   * limit too large to test. The reason is shown in the report.
   */
  skip(reason: string): never {
    throw new ScenarioSkipped(reason)
  }

  // Shared steps

  async createAccount(name: string, extra: Record<string, unknown> = {}): Promise<Session> {
    const handle = this.handle(name)
    const email = this.email(name)
    const password = this.password(name)
    const res = this.ok(await this.procedure('com.atproto.server.createAccount', { label: `create ${name}`, setup: true, body: { handle, email, password, ...extra } }))
    this.accounts.push(res.body.did)
    return { did: res.body.did, handle: res.body.handle, email, password, accessJwt: res.body.accessJwt, refreshJwt: res.body.refreshJwt }
  }
}

/**
 * Sends two calls at once and records them with the accepted one first, since which one wins differs from run to run.
 */
export async function race(t: Context, calls: [() => Promise<Call>, () => Promise<Call>]) {
  const results = await Promise.all(calls.map((c) => c()))
  const sorted = [...results].sort((a, b) => a.status - b.status)
  for (const r of sorted) t.keep(r)
  return sorted
}
