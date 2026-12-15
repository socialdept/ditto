// Runs scenarios on every target at once. Each target is judged on its own against the spec: the scenario's own checks
// and the lexicons. When a run names a target to compare with, every other target's calls are also compared with that
// target's, and the differences are reported apart from the spec verdict.

import { compare, type Entry, type Finding } from './compare.ts'
import { entriesFor, findingMatches, type Expectation } from './expectations.ts'
import { Normalizer } from './normalize.ts'
import { Random } from './random.ts'
import { Context, ExpectationFailed, ScenarioSkipped, emailDomain, ownerSuffix, type Call, type Scenario } from './scenario.ts'
import type { Target } from './targets.ts'

export type TargetRun = {
  target: string
  /** passed: every check held. failed: a check did not. crashed: the scenario threw something else. skipped: it called skip. */
  outcome: 'passed' | 'failed' | 'crashed' | 'skipped'
  reason?: string
  calls: Entry[]
  ms: number
}

/**
 * The spec verdict. pass, drift and fail come from the scenario's checks and the lexicons: fail is a broken check or a
 * response the lexicon refuses, drift a lexicon finding that is not a failure, such as an undeclared error name. The rest
 * come from the target's .ditto.yml: xfail failed as declared, xpass passed although declared to fail (fails the run),
 * skip was not run.
 */
export type Verdict = 'pass' | 'drift' | 'fail' | 'xfail' | 'xpass' | 'skip'

export type JudgedFinding = Finding & { accepted?: string }

/** How a target's calls compare with those of the target the run compares with. */
export type Comparison = {
  with: string
  /** same: nothing differs, or every difference is accepted by a differs entry. differs: something does. */
  verdict: 'same' | 'differs'
  findings: JudgedFinding[]
}

export type TargetResult = TargetRun & {
  verdict: Verdict
  findings: JudgedFinding[]
  /** The .ditto.yml entry that decided the verdict, when one did. */
  expected?: Pick<Expectation, 'status' | 'reason' | 'bug'>
  /** Present when the run compares with another target and both ran this scenario. */
  comparison?: Comparison
}

export type ScenarioResult = {
  id: string
  suite: string
  title: string
  kind: Scenario['kind']
  targets: TargetResult[]
  skipped?: string
}

async function runOne(scenario: Scenario, target: Target, tag: string, partner?: Target, seed?: string): Promise<TargetRun> {
  const t = new Context(target, tag, partner)
  if (seed) t.random = new Random(`${seed}:${scenario.id}`)
  const started = performance.now()
  let outcome: TargetRun['outcome'] = 'passed'
  let reason: string | undefined
  try {
    await scenario.run(t)
    await t.verifyStreams()
  } catch (err) {
    outcome = err instanceof ScenarioSkipped ? 'skipped' : err instanceof ExpectationFailed ? 'failed' : 'crashed'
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

/** The spec findings for one target's run: its broken check, if any, and what the lexicons say about its calls. */
export function specFindings(run: TargetRun): Finding[] {
  const findings: Finding[] = []
  run.calls.forEach((c: Entry & { lexicon?: Call['lexicon'] }, step) => {
    if (!c.lexicon) return
    findings.push({ severity: c.lexicon.kind === 'output' ? 'fail' : 'drift', step, label: c.label, detail: `Lexicon: ${c.lexicon.detail}` })
  })
  if (run.outcome !== 'passed') {
    findings.unshift({ severity: 'fail', step: Math.max(0, run.calls.length - 1), label: 'expectation', detail: run.reason ?? 'Failed.' })
  }
  return findings
}

function verdictOf(findings: Finding[]): Verdict {
  return findings.some((f) => f.severity === 'fail') ? 'fail' : findings.some((f) => f.severity === 'drift') ? 'drift' : 'pass'
}

/** Marks the findings a differs entry covers as accepted notes. A failure is never accepted: that is what fail is for. */
function accept(findings: JudgedFinding[], entries: Expectation[], used: Set<Expectation>, failuresToo: boolean): JudgedFinding[] {
  let out = findings
  for (const e of entries.filter((e) => e.status === 'differs')) {
    out = out.map((f) => {
      if (f.severity === 'note' || (f.severity === 'fail' && !failuresToo) || !findingMatches(e.match, f)) return f
      used.add(e)
      return { ...f, severity: 'note' as const, accepted: e.reason }
    })
  }
  return out
}

/**
 * Applies a target's own expectations to its spec findings. Records which entries did something, so unused ones can be
 * reported. A differs entry accepts drift here, and accepts anything in the comparison.
 */
export function applyExpectations(result: TargetResult, entries: Expectation[], used: Set<Expectation>): TargetResult {
  const findings = accept(result.findings, entries, used, false)
  let verdict = verdictOf(findings)
  let expected: TargetResult['expected']
  const known = entries.find((e) => e.status === 'fail')
  if (known) {
    // INFO: a fail entry covers spec failures only, so a scenario that now only drifts has outgrown it.
    if (verdict === 'pass' || verdict === 'drift') {
      verdict = 'xpass'
      expected = pickEntry(known)
      used.add(known)
    } else if (findings.some((f) => f.severity === 'fail' && findingMatches(known.match, f))) {
      verdict = 'xfail'
      expected = pickEntry(known)
      used.add(known)
    }
    // A failure the entry's match does not cover is a new failure, so the verdict stands.
  }
  const comparison = result.comparison && compared(result.comparison, entries, used)
  const accepted = entries.find((e) => e.status === 'differs' && used.has(e))
  if (verdict === 'pass' && !expected && accepted && comparison?.verdict !== 'differs') expected = pickEntry(accepted)
  return { ...result, findings, verdict, expected, ...(comparison ? { comparison } : {}) }
}

function compared(c: Comparison, entries: Expectation[], used: Set<Expectation>): Comparison {
  const findings = accept(c.findings, entries, used, true)
  return { ...c, findings, verdict: findings.some((f) => f.severity !== 'note') ? 'differs' : 'same' }
}

/** The comparison with a base run, or a note that the base skipped the scenario and there is nothing to compare. */
function compareRuns(baseRun: TargetRun, ran: TargetRun): Finding[] {
  if (baseRun.outcome !== 'skipped') return compare(baseRun.calls, ran.calls)
  return [{ severity: 'note', step: 0, label: 'comparison', detail: `${baseRun.target} skipped this scenario: ${baseRun.reason}` }]
}

const pickEntry = (e: Expectation) => ({ status: e.status, reason: e.reason, bug: e.bug })

export async function run(
  scenarios: Scenario[],
  targets: Target[],
  opts: { concurrency?: number; partner?: Target; compareWith?: Target; seed?: string; onResult?: (r: ScenarioResult) => void } = {},
): Promise<{ results: ScenarioResult[]; used: Set<Expectation> }> {
  const used = new Set<Expectation>()
  const runId = Math.random().toString(36).slice(2, 6)
  const results: ScenarioResult[] = new Array(scenarios.length)
  const base = opts.compareWith
  // Scenarios that move a clock run last and one at a time: a jump in time would reach anything running beside them. So
  // do scenarios that restart a PDS, and scenarios marked alone, which change something every scenario shares.
  const moves = (s: Scenario) => (s.needs?.some((n) => n === 'clock' || n === 'restart' || n === 'backup') || s.alone) ?? false
  const indexes = scenarios.map((_, i) => i)
  const timed = indexes.filter((i) => moves(scenarios[i]!))
  const queue = indexes.filter((i) => !moves(scenarios[i]!))

  async function worker(queue: number[]) {
    for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
      const scenario = scenarios[i]!
      const tag = `${runId}${i.toString(36)}`
      const missing = (scenario.needs ?? []).filter((need) => (need === 'partner' ? !opts.partner : targets.some((t) => !{ admin: t.adminPassword, plc: t.plc, mail: t.mail, oauth: t.signIn, stubs: t.stubs, clock: t.clock, restart: t.operator, backup: t.operator?.backup }[need as string] && !(t.stubs && t.services?.includes(need)))))
      if (missing.length) {
        results[i] = { id: scenario.id, suite: scenario.suite, title: scenario.title, kind: scenario.kind, targets: [], skipped: `Needs ${missing.join(', ')} on every target.` }
        opts.onResult?.(results[i]!)
        continue
      }
      const entries = targets.map((t) => entriesFor(t.expectationSet, scenario.id))
      const skips = entries.map((list) => list.find((e) => e.status === 'skip'))
      skips.forEach((s) => s && used.add(s))
      const running = targets.filter((_, n) => !skips[n])
      const runs: Awaited<ReturnType<typeof runOne>>[] = []
      if (scenario.alone || scenario.needs?.some((n) => n === 'restart' || n === 'backup')) for (const t of running) runs.push(await runOne(scenario, t, tag, opts.partner, opts.seed))
      else runs.push(...(await Promise.all(running.map((t) => runOne(scenario, t, tag, opts.partner, opts.seed)))))
      const baseRun = base ? runs[running.indexOf(base)] : undefined
      results[i] = {
        id: scenario.id,
        suite: scenario.suite,
        title: scenario.title,
        kind: scenario.kind,
        targets: targets.map((t, n): TargetResult => {
          const skip = skips[n]
          if (skip) return { target: t.name, outcome: 'passed', calls: [], ms: 0, verdict: 'skip', findings: [], expected: pickEntry(skip) }
          const ran = runs[running.indexOf(t)]!
          if (ran.outcome === 'skipped') return { ...ran, verdict: 'skip', findings: [] }
          const comparison: Comparison | undefined = baseRun && t !== base ? { with: base!.name, verdict: 'same', findings: compareRuns(baseRun, ran) } : undefined
          return applyExpectations({ ...ran, verdict: 'pass', findings: specFindings(ran), ...(comparison ? { comparison } : {}) }, entries[n]!, used)
        }),
      }
      opts.onResult?.(results[i]!)
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, () => worker(queue)))
  await worker(timed)
  return { results, used }
}

/** Whether a run fails: a spec failure or a known failure that passes, and with failOnDifferences, a difference. */
export function failed(results: ScenarioResult[], judged: string[], failOnDifferences = false): boolean {
  return results.some((r) =>
    r.targets.some((t) => judged.includes(t.target) && (t.verdict === 'fail' || t.verdict === 'xpass' || (failOnDifferences && t.comparison?.verdict === 'differs'))),
  )
}
