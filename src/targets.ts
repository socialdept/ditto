import { REFERENCE_SIGN_IN, type SignInDef } from './sign-in.ts'
import { dirname, resolve } from 'node:path'
import { loadExpectations, type ExpectationSet } from './expectations.ts'
import { MAIL_KINDS, type MailKind } from './mail.ts'

// A target is one running PDS. A targets file names them and says which one is the reference.

export type Target = {
  name: string
  /** Base URL the harness calls, such as http://ref:3000. */
  url: string
  /** Domain new handles go under, without a leading dot, such as bench.test. */
  handleDomain: string
  /** Admin password for com.atproto.admin.* calls, when the target has one. */
  adminPassword?: string
  /** The PLC directory this PDS uses, for checks that need a DID's signing key. */
  plc?: string
  /** The host the PDS names itself by, in its DID document and PLC entries, when it differs from the url's. */
  publicHost?: string
  /** The mail catcher this PDS sends to, for flows that email a code. Its API's base URL. */
  mail?: string
  /** What kind of catcher `mail` is: mailpit (the default), mailhog, or atmosfera, an Atmosfera sandbox's mail service. */
  mailKind?: MailKind
  /**
   * How ditto gets through this PDS's OAuth sign-in pages. The reference and the partner use the reference's own, and
   * a candidate's comes from oauth in its .ditto.yml. Without one, the scenarios that sign in through OAuth are skipped.
   */
  signIn?: SignInDef
  /** Path to the candidate's .ditto.yml, relative to the targets file. */
  expectations?: string
  /** The parsed expectations, filled in when the targets are loaded. */
  expectationSet?: ExpectationSet
}

export type TargetsFile = {
  /** Name of the target whose answers count as correct. */
  reference: string
  /**
   * Name of a second reference PDS, never a candidate. Scenarios that need two PDSes, such as migration, pair each
   * target with it, so one end is always the reference implementation.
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
    if (t.expectations) t.expectationSet = await loadExpectations(resolve(dirname(path), t.expectations))
  }
  if (!data.targets.some((t) => t.name === data.reference)) {
    throw new Error(`The reference "${data.reference}" is not one of the targets.`)
  }
  return data
}

export function pick(file: TargetsFile, names?: string[]): { reference: Target; partner?: Target; candidates: Target[] } {
  const reference = file.targets.find((t) => t.name === file.reference)!
  const partner = file.partner ? file.targets.find((t) => t.name === file.partner) : undefined
  if (file.partner && !partner) throw new Error(`No target named "${file.partner}" to be the partner.`)
  reference.signIn = REFERENCE_SIGN_IN
  if (partner) partner.signIn = REFERENCE_SIGN_IN
  const others = file.targets.filter((t) => t.name !== file.reference && t.name !== file.partner)
  for (const t of others) t.signIn = t.expectationSet?.signIn
  if (!names?.length) return { reference, partner, candidates: others }
  const candidates = names.map((n) => {
    const t = others.find((o) => o.name === n)
    if (!t) throw new Error(`No candidate named "${n}". Candidates: ${others.map((o) => o.name).join(', ')}.`)
    return t
  })
  return { reference, partner, candidates }
}
