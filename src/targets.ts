import { REFERENCE_SIGN_IN, type SignInDef } from './sign-in.ts'
import { dirname, resolve } from 'node:path'
import { loadExpectations, type ExpectationSet } from './expectations.ts'
import { MAIL_KINDS, type MailKind } from './mail.ts'
import type { Operator } from './operator.ts'

// A target is one running PDS. A targets file names them, and may name one to compare the others with and one to be the
// partner for scenarios that need a second PDS.

export type Target = {
  name: string
  /** Base URL the harness calls, such as http://ref:3000. */
  url: string
  /** Domain new handles go under, without a leading dot, such as bench.test. */
  handleDomain: string
  /** Admin password for com.atproto.admin.* calls, when the target has one. */
  adminPassword?: string
  /** The rate limit bypass key, sent in X-RateLimit-Bypass, when the PDS is set up with one. */
  rateLimitBypassKey?: string
  /** The PLC directory this PDS uses, for checks that need a DID's signing key. */
  plc?: string
  /** The host the PDS names itself by, in its DID document and PLC entries, when it differs from the url's. */
  publicHost?: string
  /** The stub services this PDS can reach (src/stubs/server.ts), for scenarios that need a service to call out to. */
  stubs?: string
  /**
   * The run services this PDS is set up with (src/stubs/server.ts): tls when it trusts the run's CA, relay, ozone or
   * appview when its settings point at that service, and dns when it looks names up on the stubs' DNS server. Scenarios
   * that need one skip a PDS without it.
   */
  services?: string[]
  /** The mail catcher this PDS sends to, for flows that email a code. Its API's base URL. */
  mail?: string
  /** What kind of catcher `mail` is: mailpit (the default), mailhog, or atmosfera, an Atmosfera sandbox's mail service. */
  mailKind?: MailKind
  /**
   * How ditto gets through this PDS's OAuth sign-in pages. The reference and the partner use the reference's own, and
   * a candidate's comes from oauth in its .ditto.yml. Without one, the scenarios that sign in through OAuth are skipped.
   */
  signIn?: SignInDef
  /**
   * The implementation the target runs, when ditto knows it. bluesky is the Bluesky PDS: ditto supplies its sign-in and
   * its known results, unless the target names its own .ditto.yml.
   */
  implementation?: Implementation
  /**
   * A file the PDS reads its clock offset from, as ditto's run sees it. ditto writes the offset as `+<seconds>`, the
   * format libfaketime reads, and only ever moves it forward. Without one, the scenarios that need time to pass are skipped.
   */
  clock?: string
  /** Seconds the target's clock has been moved forward in this run. */
  clockOffset?: number
  /**
   * How ditto restarts the PDS, or backs it up and restores it, for the persistence scenarios (src/operator.ts). ditto ci
   * sets it for the PDSes it starts. Without one, those scenarios are skipped.
   */
  operator?: Operator
  /** Path to the target's .ditto.yml, relative to the targets file. */
  expectations?: string
  /** The parsed expectations, filled in when the targets are loaded. */
  expectationSet?: ExpectationSet
}

export const IMPLEMENTATIONS = ['bluesky'] as const
export type Implementation = (typeof IMPLEMENTATIONS)[number]

/** ditto's own .ditto.yml for each implementation it knows. */
export const KNOWN_RESULTS: Record<Implementation, string> = { bluesky: resolve(import.meta.dir, '../ci/bluesky.ditto.yml') }

export type TargetsFile = {
  /**
   * Name of the target the others are compared with, call by call. The comparison is reported apart from the spec
   * verdict, and fails the run only with --fail-on-differences.
   */
  compare?: string
  /** Before 0.2, the target the others were judged against. Read as compare. */
  reference?: string
  /**
   * Name of a PDS that is the other end in scenarios that need two, such as migration. It is never judged itself.
   */
  partner?: string
  targets: Target[]
}

export async function loadTargets(path: string): Promise<TargetsFile> {
  const file = Bun.file(path)
  if (!(await file.exists())) throw new Error(`No targets file at ${path}.`)
  const data = (await file.json()) as TargetsFile
  for (const t of data.targets) {
    if (!t.name || !t.url || !t.handleDomain) throw new Error(`Target ${JSON.stringify(t)} needs name, url and handleDomain.`)
    t.url = t.url.replace(/\/+$/, '')
    t.handleDomain = t.handleDomain.replace(/^\./, '')
    if (t.mailKind && !MAIL_KINDS.includes(t.mailKind)) throw new Error(`Target ${t.name} has mailKind "${t.mailKind}". Use ${MAIL_KINDS.join(', ')}.`)
    if (t.implementation && !IMPLEMENTATIONS.includes(t.implementation)) throw new Error(`Target ${t.name} has implementation "${t.implementation}". Use ${IMPLEMENTATIONS.join(', ')}.`)
    if (t.expectations) t.expectationSet = await loadExpectations(resolve(dirname(path), t.expectations))
  }
  return data
}

/** Gives targets of a known implementation ditto's known results for it, when they name none of their own. */
export async function attachKnownResults(file: TargetsFile) {
  for (const t of file.targets) {
    if (t.implementation && !t.expectationSet && t.name !== file.partner) t.expectationSet = await loadExpectations(KNOWN_RESULTS[t.implementation])
  }
}

/**
 * The targets a run judges, the one it compares with, and the partner. compareWith names the target to compare with,
 * overriding the file's compare. names narrows the judged targets. The compared target is always run.
 */
export function pick(file: TargetsFile, opts: { names?: string[]; compareWith?: string } = {}): { targets: Target[]; compareWith?: Target; partner?: Target } {
  const compareName = opts.compareWith ?? file.compare ?? file.reference
  const partner = file.partner ? file.targets.find((t) => t.name === file.partner) : undefined
  if (file.partner && !partner) throw new Error(`No target named "${file.partner}" to be the partner.`)
  const judged = file.targets.filter((t) => t !== partner)
  const compareWith = compareName ? judged.find((t) => t.name === compareName) : undefined
  if (compareName && !compareWith) throw new Error(`No target named "${compareName}" to compare with. Targets: ${judged.map((t) => t.name).join(', ')}.`)
  for (const t of [...judged, ...(partner ? [partner] : [])]) t.signIn = t.expectationSet?.signIn ?? (t.implementation === 'bluesky' ? REFERENCE_SIGN_IN : undefined)
  if (!opts.names?.length) return { targets: judged, compareWith, partner }
  const named = opts.names.map((n) => {
    const t = judged.find((o) => o.name === n)
    if (!t) throw new Error(`No target named "${n}". Targets: ${judged.map((o) => o.name).join(', ')}.`)
    return t
  })
  if (compareWith && !named.includes(compareWith)) named.push(compareWith)
  return { targets: named, compareWith, partner }
}
