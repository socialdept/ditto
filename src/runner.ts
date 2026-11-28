// Runs scenarios on the reference and every candidate at once, then compares what each candidate answered.

import { compare, type Entry, type Finding } from './compare.ts'
import { Normalizer } from './normalize.ts'
import { Context, ExpectationFailed, type Call, type Scenario } from './scenario.ts'
import type { Target } from './targets.ts'

export type TargetRun = {
  target: string
  /** passed: every expectation held. failed: an expectation did not. crashed: the scenario threw something else. */
  outcome: 'passed' | 'failed' | 'crashed'
  reason?: string
  calls: Entry[]
  ms: number
}

export type Verdict = 'pass' | 'drift' | 'fail'

export type ScenarioResult = {
  suite: string
  title: string
  kind: Scenario['kind']
  /** The reference did not meet the scenario's own expectations, so the scenario needs fixing. */
  broken: boolean
  /** The scenario's known reference quirk, and whether the reference still shows it. */
  quirk?: { text: string; seen: boolean }
  reference: TargetRun
  candidates: (TargetRun & { verdict: Verdict; findings: Finding[] })[]
  skipped?: string
}

async function runOne(scenario: Scenario, target: Target, tag: string): Promise<TargetRun> {
  const t = new Context(target, tag)
  const started = performance.now()
  let outcome: TargetRun['outcome'] = 'passed'
  let reason: string | undefined
  try {
    await scenario.run(t)
  } catch (err) {
    outcome = err instanceof ExpectationFailed ? 'failed' : 'crashed'
    reason = err instanceof Error ? err.message : String(err)
  }
  const host = new URL(target.url).host
  const normalizer = new Normalizer({
    [`did:web:${host.split(':')[0]}`]: '<pds-did>',
    [target.url]: '<pds-url>',
    [host]: '<pds-host>',
    [target.handleDomain]: '<handle-domain>',
    [tag]: '<run>',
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
  const verdict: Verdict = findings.some((f) => f.severity === 'fail') ? 'fail' : findings.some((f) => f.severity === 'drift') ? 'drift' : 'pass'
  return { ...candidate, verdict, findings }
}

export async function run(
  scenarios: Scenario[],
  reference: Target,
  candidates: Target[],
  opts: { concurrency?: number; onResult?: (r: ScenarioResult) => void } = {},
): Promise<ScenarioResult[]> {
  const runId = Math.random().toString(36).slice(2, 6)
  const results: ScenarioResult[] = new Array(scenarios.length)
  let next = 0

  async function worker() {
    while (next < scenarios.length) {
      const i = next++
      const scenario = scenarios[i]!
      const tag = `${runId}${i.toString(36)}`
      const missing = (scenario.needs ?? []).filter((need) => need === 'admin' && [reference, ...candidates].some((t) => !t.adminPassword))
      if (missing.length) {
        const empty: TargetRun = { target: reference.name, outcome: 'passed', calls: [], ms: 0 }
        results[i] = { suite: scenario.suite, title: scenario.title, kind: scenario.kind, broken: false, reference: empty, candidates: [], skipped: `Needs ${missing.join(', ')} on every target.` }
        opts.onResult?.(results[i]!)
        continue
      }
      const [ref, ...cands] = await Promise.all([reference, ...candidates].map((t) => runOne(scenario, t, tag)))
      results[i] = {
        suite: scenario.suite,
        title: scenario.title,
        kind: scenario.kind,
        broken: ref!.outcome !== 'passed' && !scenario.quirk,
        quirk: scenario.quirk ? { text: scenario.quirk, seen: ref!.outcome !== 'passed' } : undefined,
        reference: ref!,
        candidates: cands.map((c) => judge(ref!, c, scenario.quirk)),
      }
      opts.onResult?.(results[i]!)
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker))
  return results
}
