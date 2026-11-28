// Runs scenarios on the reference and every candidate at once, then compares what each candidate answered.

import { compare, type Entry, type Finding } from './compare.ts'
import { entriesFor, findingMatches, type Expectation } from './expectations.ts'
import { Normalizer } from './normalize.ts'
import { Context, ExpectationFailed, emailDomain, ownerSuffix, type Call, type Scenario } from './scenario.ts'
import type { Target } from './targets.ts'

export type TargetRun = {
  target: string
  /** passed: every expectation held. failed: an expectation did not. crashed: the scenario threw something else. */
  outcome: 'passed' | 'failed' | 'crashed'
  reason?: string
  calls: Entry[]
  ms: number
}

/**
 * pass, drift and fail come from the comparison. The rest come from the candidate's .ditto.yml:
 * xfail failed as declared, xpass passed although declared to fail (fails the run), skip was not run.
 */
export type Verdict = 'pass' | 'drift' | 'fail' | 'xfail' | 'xpass' | 'skip'

export type CandidateResult = TargetRun & {
  verdict: Verdict
  findings: (Finding & { accepted?: string })[]
  /** The .ditto.yml entry that decided the verdict, when one did. */
  expected?: Pick<Expectation, 'status' | 'reason' | 'bug'>
}

export type ScenarioResult = {
  id: string
  suite: string
  title: string
  kind: Scenario['kind']
  /** The reference did not meet the scenario's own expectations, so the scenario needs fixing. */
  broken: boolean
  /** The scenario's known reference quirk, and whether the reference still shows it. */
  quirk?: { text: string; seen: boolean }
  reference: TargetRun
  candidates: CandidateResult[]
  skipped?: string
}

async function runOne(scenario: Scenario, target: Target, tag: string, partner?: Target): Promise<TargetRun> {
  const t = new Context(target, tag, partner)
  const started = performance.now()
  let outcome: TargetRun['outcome'] = 'passed'
  let reason: string | undefined
  try {
    await scenario.run(t)
  } catch (err) {
    outcome = err instanceof ExpectationFailed ? 'failed' : 'crashed'
    reason = err instanceof Error ? err.message : String(err)
  } finally {
    t.close()
  }
  const host = new URL(target.url).host
  const normalizer = new Normalizer({
    [`did:web:${host.split(':')[0]}`]: '<pds-did>',
    [target.url]: '<pds-url>',
    [host]: '<pds-host>',
    ...(target.publicHost ? { [`did:web:${target.publicHost}`]: '<pds-did>', [target.publicHost]: '<pds-host>' } : {}),
    [target.handleDomain]: '<handle-domain>',
    [tag]: '<run>',
    [`${tag}${ownerSuffix(target.name)}`]: '<run>-<owner>',
    [emailDomain(target.name)]: '<email-domain>',
    ...(partner
      ? {
          [partner.url]: '<partner-url>',
          [new URL(partner.url).host]: '<partner-host>',
          [partner.handleDomain]: '<partner-handle-domain>',
          ...(partner.publicHost ? { [`did:web:${partner.publicHost}`]: '<partner-did>', [partner.publicHost]: '<partner-host>' } : {}),
        }
      : {}),
  })
  return { target: target.name, outcome, reason, calls: t.calls.map((c) => entry(c, normalizer)), ms: Math.round(performance.now() - started) }
}

function entry(c: Call, n: Normalizer): Entry & { lexicon?: Call['lexicon']; ms: number } {
  return {
    label: c.label,
    nsid: c.nsid,
    status: c.status,
    contentType: c.contentType,
    error: c.error,
    message: c.message === undefined ? undefined : n.string(c.message),
    body: c.body === undefined || c.status >= 400 ? undefined : n.value(c.body),
    bytes: c.bytes?.length,
    ignore: c.ignore,
    setup: c.setup,
    lexicon: c.lexicon,
    ms: c.ms,
  }
}

function judge(reference: TargetRun, candidate: TargetRun, quirk?: string) {
  // Against a reference with a known quirk, differences from it are only notes. The expectations decide.
  const findings = compare(reference.calls, candidate.calls).map((f) => (quirk ? { ...f, severity: 'note' as const } : f))
  candidate.calls.forEach((c: Entry & { lexicon?: Call['lexicon'] }, step) => {
    if (!c.lexicon) return
    // An error name the reference also returns is the reference's choice, so only the diff reports it.
    if (c.lexicon.kind === 'error-name' && c.error === reference.calls[step]?.error) return
    const severity = c.lexicon.kind === 'output' ? 'fail' : 'drift'
    findings.push({ severity, step, label: c.label, detail: `Lexicon: ${c.lexicon.detail}` })
  })
  if (candidate.outcome !== 'passed' && (reference.outcome === 'passed' || quirk)) {
    findings.unshift({ severity: 'fail', step: candidate.calls.length - 1, label: 'expectation', detail: candidate.reason ?? 'Failed.' })
  }
  return { ...candidate, verdict: verdictOf(findings), findings }
}

function verdictOf(findings: Finding[]): Verdict {
  return findings.some((f) => f.severity === 'fail') ? 'fail' : findings.some((f) => f.severity === 'drift') ? 'drift' : 'pass'
}

/** Applies a candidate's own expectations. Records which entries did something, so unused ones can be reported. */
export function applyExpectations(result: CandidateResult, entries: Expectation[], used: Set<Expectation>): CandidateResult {
  let findings = result.findings
  for (const e of entries.filter((e) => e.status === 'differs')) {
    findings = findings.map((f) => {
      if (f.severity === 'note' || !findingMatches(e.match, f)) return f
      used.add(e)
      return { ...f, severity: 'note' as const, accepted: e.reason }
    })
  }
  let verdict = verdictOf(findings)
  const accepted = entries.find((e) => e.status === 'differs' && used.has(e))
  let expected: CandidateResult['expected'] = verdict === 'pass' && accepted ? pickEntry(accepted) : undefined

  const known = entries.find((e) => e.status === 'fail')
  if (known) {
    if (verdict === 'pass') {
      verdict = 'xpass'
      expected = pickEntry(known)
      used.add(known)
    } else if (findings.some((f) => f.severity !== 'note' && findingMatches(known.match, f))) {
      verdict = 'xfail'
      expected = pickEntry(known)
      used.add(known)
    }
    // A failure the entry's match does not cover is a new failure, so the verdict stands.
  }
  return { ...result, findings, verdict, expected }
}

const pickEntry = (e: Expectation) => ({ status: e.status, reason: e.reason, bug: e.bug })

export async function run(
  scenarios: Scenario[],
  reference: Target,
  candidates: Target[],
  opts: { concurrency?: number; partner?: Target; onResult?: (r: ScenarioResult) => void } = {},
): Promise<{ results: ScenarioResult[]; used: Set<Expectation> }> {
  const used = new Set<Expectation>()
  const runId = Math.random().toString(36).slice(2, 6)
  const results: ScenarioResult[] = new Array(scenarios.length)
  let next = 0

  async function worker() {
    while (next < scenarios.length) {
      const i = next++
      const scenario = scenarios[i]!
      const tag = `${runId}${i.toString(36)}`
      const missing = (scenario.needs ?? []).filter((need) => (need === 'partner' ? !opts.partner : [reference, ...candidates].some((t) => !{ admin: t.adminPassword, plc: t.plc, mail: t.mail, oauth: t.oauthSignIn }[need])))
      if (missing.length) {
        const empty: TargetRun = { target: reference.name, outcome: 'passed', calls: [], ms: 0 }
        results[i] = { id: scenario.id, suite: scenario.suite, title: scenario.title, kind: scenario.kind, broken: false, reference: empty, candidates: [], skipped: `Needs ${missing.join(', ')} on every target.` }
        opts.onResult?.(results[i]!)
        continue
      }
      const entries = candidates.map((c) => entriesFor(c.expectationSet, scenario.id))
      const skips = entries.map((list) => list.find((e) => e.status === 'skip'))
      skips.forEach((s) => s && used.add(s))
      const running = candidates.filter((_, n) => !skips[n])
      const [ref, ...ran] = await Promise.all([reference, ...running].map((t) => runOne(scenario, t, tag, opts.partner)))
      const cands: CandidateResult[] = candidates.map((c, n) => {
        const skip = skips[n]
        if (skip) return { target: c.name, outcome: 'passed', calls: [], ms: 0, verdict: 'skip', findings: [], expected: pickEntry(skip) }
        const judged = judge(ref!, ran[running.indexOf(c)]!, scenario.quirk)
        return applyExpectations(judged, entries[n]!, used)
      })
      results[i] = {
        id: scenario.id,
        suite: scenario.suite,
        title: scenario.title,
        kind: scenario.kind,
        broken: ref!.outcome !== 'passed' && !scenario.quirk,
        quirk: scenario.quirk ? { text: scenario.quirk, seen: ref!.outcome !== 'passed' } : undefined,
        reference: ref!,
        candidates: cands,
      }
      opts.onResult?.(results[i]!)
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker))
  return { results, used }
}
