// Known results a candidate declares about itself, in a .ditto.yml in its own repo. Modelled on pytest's strict xfail
// (a known failure that starts passing fails the run until its entry is removed), Chromium's TestExpectations (every
// entry gives a reason, patterns may end in *), WPT's per-subtest expectations (an entry can forgive single findings,
// not a whole scenario) and Autobahn's excluded cases (skip what the candidate does not implement).

import { dirname, resolve } from 'node:path'
import type { Finding } from './compare.ts'
import { parseSignIn, type SignInDef } from './sign-in.ts'

export type Status = 'fail' | 'differs' | 'skip'

export type Match = {
  /** The step's label, such as "com.atproto.server.getSession" or "create alice". */
  label?: string
  /** The body path a finding is about, such as "didDoc" or "records[].cid". */
  path?: string
  /** The finding's text, such as "Error Unauthorized, reference AuthMissing." */
  detail?: string
}

export type Expectation = {
  /** A scenario id from `ditto list`, or a prefix ending in *, such as repo.blobs.* */
  scenario: string
  /**
   * fail: known to fail, to be fixed. Passing again fails the run until the entry is removed.
   * differs: a deliberate difference. Only the findings that match are forgiven.
   * skip: not run on this candidate.
   */
  status: Status
  reason: string
  bug?: string
  /** Narrows the entry to findings that match, or that match any of a list. Patterns are whole-string, * is a wildcard. */
  match?: Match | Match[]
}

export type ExpectationSet = {
  source: string
  expectations: Expectation[]
  /** Regular expressions for the codes this PDS emails, from mail.codes. The first match in a message is the code. */
  codes?: string[]
  /** How ditto gets through this PDS's OAuth sign-in and consent pages, from oauth. */
  signIn?: SignInDef
  /** The file as written, so a baseline rewrites only its expectations and keeps the rest with its comments. */
  text?: string
}

/** The reference PDS's codes: two groups of five letters and digits, such as ABCDE-12345. */
export const DEFAULT_CODES = ['\\b[A-Z0-9]{5}-[A-Z0-9]{5}\\b']

const TOP_KEYS = ['expectations', 'mail', 'oauth']

const STATUSES: Status[] = ['fail', 'differs', 'skip']
const MATCH_KEYS = ['label', 'path', 'detail']

export function parseExpectations(text: string, source: string): ExpectationSet {
  const data = Bun.YAML.parse(text) as { expectations?: unknown; mail?: { codes?: unknown }; oauth?: unknown } | null
  const unknownTop = Object.keys(data ?? {}).filter((k) => !TOP_KEYS.includes(k))
  if (unknownTop.length) throw new Error(`${source}: unknown keys ${unknownTop.join(', ')}. Use ${TOP_KEYS.join(', ')}.`)
  const codes = parseCodes(data?.mail, source)
  const signIn = parseSignIn(data?.oauth, source)
  const list = data?.expectations ?? []
  if (!Array.isArray(list)) throw new Error(`${source}: expectations must be a list.`)
  const expectations = list.map((raw, i) => {
    const e = raw as Expectation
    const where = `${source}: entry ${i + 1}`
    if (!e || typeof e.scenario !== 'string' || !e.scenario) throw new Error(`${where} needs a scenario.`)
    if (!STATUSES.includes(e.status)) throw new Error(`${where} has status "${e.status}". Use ${STATUSES.join(', ')}.`)
    if (typeof e.reason !== 'string' || !e.reason.trim()) throw new Error(`${where} needs a reason.`)
    if (e.scenario.includes('*') && !e.scenario.endsWith('*')) throw new Error(`${where}: a scenario pattern may only end in *.`)
    if (e.match) {
      if (e.status === 'skip') throw new Error(`${where}: skip cannot have a match, because nothing runs.`)
      for (const m of [e.match].flat()) {
        const keys = Object.keys(m ?? {})
        const unknown = keys.filter((k) => !MATCH_KEYS.includes(k))
        if (unknown.length) throw new Error(`${where}: match has unknown keys ${unknown.join(', ')}. Use ${MATCH_KEYS.join(', ')}.`)
        if (!keys.length) throw new Error(`${where}: a match needs at least one of ${MATCH_KEYS.join(', ')}.`)
      }
    }
    return e
  })
  return { source, expectations, ...(codes ? { codes } : {}), ...(signIn ? { signIn } : {}), text }
}

function parseCodes(mail: { codes?: unknown } | undefined, source: string): string[] | undefined {
  if (mail === undefined || mail === null) return undefined
  const keys = Object.keys(mail).filter((k) => k !== 'codes')
  if (keys.length) throw new Error(`${source}: mail has unknown keys ${keys.join(', ')}. Use codes.`)
  if (mail.codes === undefined) return undefined
  const codes = [mail.codes].flat()
  for (const c of codes) {
    if (typeof c !== 'string' || !c) throw new Error(`${source}: mail.codes must be a regular expression or a list of them.`)
    try {
      new RegExp(c)
    } catch (err) {
      throw new Error(`${source}: mail.codes has an invalid regular expression ${JSON.stringify(c)}: ${(err as Error).message}`)
    }
  }
  return codes as string[]
}

export async function loadExpectations(path: string): Promise<ExpectationSet> {
  const file = Bun.file(path)
  if (!(await file.exists())) throw new Error(`No expectations file at ${path}.`)
  const set = parseExpectations(await file.text(), path)
  // A sign-in module's path is relative to the .ditto.yml. Its source travels with the set.
  if (set.signIn && 'module' in set.signIn) {
    const module = Bun.file(resolve(dirname(path), set.signIn.module))
    if (!(await module.exists())) throw new Error(`${path}: oauth.sign-in names ${set.signIn.module}, but there is no file there.`)
    set.signIn.code = await module.text()
  }
  return set
}

export function scenarioMatches(pattern: string, id: string) {
  return pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : pattern === id
}

function glob(pattern: string, value: string | undefined) {
  if (value === undefined) return false
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's')
  return re.test(value)
}

export function findingMatches(match: Match | Match[] | undefined, f: Finding): boolean {
  if (!match) return true
  if (Array.isArray(match)) return match.some((m) => findingMatches(m, f))
  return (
    (match.label === undefined || glob(match.label, f.label)) &&
    (match.path === undefined || glob(match.path, f.path?.replace(/\[\d+\]/g, '[]'))) &&
    (match.detail === undefined || glob(match.detail, f.detail))
  )
}

export function entriesFor(set: ExpectationSet | undefined, id: string) {
  return (set?.expectations ?? []).filter((e) => scenarioMatches(e.scenario, id))
}

/** Turns failing scenarios into fail entries, keeping every entry the file already has. */
export function baseline(existing: ExpectationSet | undefined, failing: string[], date: string): string {
  const kept = existing?.expectations ?? []
  const added = failing.filter((id) => !kept.some((e) => scenarioMatches(e.scenario, id)))
  const all: Expectation[] = [...kept, ...added.map((id) => ({ scenario: id, status: 'fail' as const, reason: `Fails as of ${date}. Replace this with the reason.` }))]
  const entries: string[] = []
  for (const e of all) {
    entries.push(`  - scenario: ${e.scenario}`, `    status: ${e.status}`, `    reason: ${JSON.stringify(e.reason)}`)
    if (e.bug) entries.push(`    bug: ${e.bug}`)
    // JSON is valid YAML, and keeps a single match and a list of them the same shape on the way back in.
    if (e.match) entries.push(`    match: ${JSON.stringify(e.match)}`)
  }
  if (existing?.text) return replaceExpectations(existing.text, entries)

  const lines = [
    '# Known results for this PDS, read by ditto.',
    '# status: fail (known failure, to be fixed), differs (deliberate difference), skip (not run).',
    '# A fail entry whose scenario passes again fails the run until the entry is removed.',
    '',
  ]
  if (existing?.codes) lines.push('mail:', `  codes: ${JSON.stringify(existing.codes)}`, '')
  if (existing?.signIn) {
    const { code: _, ...signIn } = existing.signIn as { code?: string }
    lines.push(`oauth: ${JSON.stringify({ 'sign-in': signIn })}`, '')
  }
  lines.push(entries.length ? 'expectations:' : 'expectations: []', ...entries)
  return `${lines.join('\n')}\n`
}

/** Swaps the top-level expectations block of a file for new entries, keeping every other line as written. */
function replaceExpectations(text: string, entries: string[]): string {
  const lines = text.replace(/\n+$/, '').split('\n')
  const block = entries.length ? ['expectations:', ...entries] : ['expectations: []']
  const start = lines.findIndex((l) => /^expectations:/.test(l))
  if (start < 0) return `${[...lines, '', ...block].join('\n')}\n`
  // The block runs to the next top-level key. Comments and blank lines right before that key belong to it.
  let end = lines.findIndex((l, i) => i > start && /^[^\s#]/.test(l))
  if (end < 0) end = lines.length
  while (end - 1 > start && /^(#.*)?$/.test(lines[end - 1]!)) end--
  return `${[...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n')}\n`
}

