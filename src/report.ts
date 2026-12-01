import type { Expectation } from './expectations.ts'
import type { ScenarioResult, Verdict } from './runner.ts'

const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: number) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s)
const red = paint(31)
const green = paint(32)
const yellow = paint(33)
const dim = paint(2)

const PAINT: Record<Verdict, (s: string) => string> = { pass: green, drift: yellow, fail: red, xpass: red, xfail: dim, skip: dim }
/** Worst first: the line's mark is the worst verdict among its candidates. */
const ORDER: Verdict[] = ['fail', 'xpass', 'drift', 'xfail', 'skip', 'pass']
const MARK: Record<Verdict, string> = { fail: 'fail', xpass: 'xpas', drift: 'drft', xfail: 'xfal', skip: 'skip', pass: 'pass' }

const mark = (f: { severity: string; accepted?: string }) => (f.severity === 'fail' ? red('fail') : f.severity === 'drift' ? yellow('drft') : dim(f.accepted ? 'okay' : 'note'))

export function line(r: ScenarioResult): string {
  const name = `${r.id} ${dim(`(${r.kind})`)}`
  if (r.skipped) return `${dim('skip')}  ${name}  ${dim(r.skipped)}`
  const parts = r.targets.map((t) => PAINT[t.verdict](`${t.target}:${t.verdict}`) + (t.comparison?.verdict === 'differs' ? yellow(` (differs from ${t.comparison.with})`) : ''))
  const worst = ORDER.find((v) => r.targets.some((t) => t.verdict === v)) ?? 'pass'
  return `${PAINT[worst](MARK[worst])}  ${name}  ${parts.join(' ')}`
}

export function details(results: ScenarioResult[], verbose: boolean): string {
  const out: string[] = []
  for (const r of results) {
    for (const t of r.targets) {
      // A skip from .ditto.yml is already known, so only --verbose repeats it. One the scenario chose is always shown.
      if (t.verdict === 'skip' && t.expected && !verbose) continue
      const head = () => out.push('', `${r.id}  ${dim(`on ${t.target}`)}`)
      if (t.verdict === 'xpass') {
        head()
        const drifts = t.findings.filter((f) => f.severity === 'drift')
        if (!drifts.length) {
          out.push(`  ${red('xpas')}  Passes, but .ditto.yml says it fails ("${t.expected?.reason}"). Remove the entry, or make it a differs entry if it was for a difference from another PDS.`)
          continue
        }
        out.push(`  ${red('xpas')}  Only drifts, but .ditto.yml says it fails ("${t.expected?.reason}"). A fail entry covers spec failures only. Make it a differs entry for the drift below, or remove it.`)
        for (const f of drifts) out.push(`  ${mark(f)}  ${dim(`#${f.step + 1} ${f.label}`)}  ${f.detail}`)
        continue
      }
      const quiet = t.verdict === 'xfail' && !verbose
      const findings = quiet ? [] : t.findings.filter((f) => verbose || f.severity !== 'note')
      const differences = (t.comparison?.findings ?? []).filter((f) => verbose || f.severity !== 'note')
      if (t.verdict === 'skip' && !t.expected) {
        head()
        out.push(`  ${dim('skip')}  ${t.reason}`)
        continue
      }
      if (!findings.length && !differences.length && !(verbose && t.expected)) continue
      head()
      if (t.expected) out.push(`  ${dim(`expected ${t.expected.status}: ${t.expected.reason}${t.expected.bug ? ` (${t.expected.bug})` : ''}`)}`)
      for (const f of findings) out.push(`  ${mark(f)}  ${dim(`#${f.step + 1} ${f.label}`)}  ${f.detail}${f.accepted ? dim(`  accepted: ${f.accepted}`) : ''}`)
      if (differences.length) out.push(`  ${dim(`compared with ${t.comparison!.with}:`)}`)
      for (const f of differences) out.push(`    ${f.severity === 'note' ? mark(f) : yellow('diff')}  ${dim(`#${f.step + 1} ${f.label}`)}  ${f.detail}${f.accepted ? dim(`  accepted: ${f.accepted}`) : ''}`)
    }
  }
  return out.join('\n')
}

export function unused(idle: { target: string; entry: Expectation; known: boolean }[]): string {
  if (!idle.length) return ''
  const out = ['', yellow('Expectations that did nothing:')]
  for (const { target, entry, known } of idle) {
    const why = known ? (entry.status === 'differs' ? 'no finding matched' : 'nothing to do') : 'no scenario has this id'
    out.push(`  ${dim(target)}  ${entry.status} ${entry.scenario}  ${dim(why)}`)
  }
  return out.join('\n')
}

export function summary(results: ScenarioResult[], comparedWith?: string): string {
  const ran = results.filter((r) => !r.skipped)
  const names = [...new Set(ran.flatMap((r) => r.targets.map((t) => t.target)))]
  const rows = names.map((name) => {
    const runs = ran.map((r) => r.targets.find((t) => t.target === name))
    const verdicts = runs.map((t) => t?.verdict)
    const counts = ORDER.slice()
      .reverse()
      .map((v) => [v, verdicts.filter((x) => x === v).length] as const)
      .filter(([v, n]) => n > 0 || v === 'pass' || v === 'fail')
    const differs = runs.filter((t) => t?.comparison?.verdict === 'differs').length
    const compared = comparedWith && name !== comparedWith ? `, ${differs} differ from ${comparedWith}` : ''
    return `${name}: ${counts.map(([v, n]) => `${n} ${v}`).join(', ')}${compared}`
  })
  return ['', ...rows, dim(`${ran.length} scenarios, ${results.length - ran.length} skipped`)].join('\n')
}
