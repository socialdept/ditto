import { dirname, resolve } from 'node:path'
import { loadExpectations, type ExpectationSet } from './expectations.ts'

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
  /** An Atmosfera mail service (GET /mail/codes?to=), for flows that email a code. */
  mail?: string
  /** Path to the candidate's .ditto.yml, relative to the targets file. */
  expectations?: string
  /** The parsed expectations, filled in when the targets are loaded. */
  expectationSet?: ExpectationSet
}

export type TargetsFile = {
  /** Name of the target whose answers count as correct. */
  reference: string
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
    if (t.expectations) t.expectationSet = await loadExpectations(resolve(dirname(path), t.expectations))
  }
  if (!data.targets.some((t) => t.name === data.reference)) {
    throw new Error(`The reference "${data.reference}" is not one of the targets.`)
  }
  return data
}

export function pick(file: TargetsFile, names?: string[]): { reference: Target; candidates: Target[] } {
  const reference = file.targets.find((t) => t.name === file.reference)!
  const others = file.targets.filter((t) => t.name !== file.reference)
  if (!names?.length) return { reference, candidates: others }
  const candidates = names.map((n) => {
    const t = others.find((o) => o.name === n)
    if (!t) throw new Error(`No candidate named "${n}". Candidates: ${others.map((o) => o.name).join(', ')}.`)
    return t
  })
  return { reference, candidates }
}
