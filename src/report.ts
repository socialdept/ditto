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

export function line(r: ScenarioResult): string {
  const name = `${r.id} ${dim(`(${r.kind})`)}`
  if (r.skipped) return `${dim('skip')}  ${name}  ${dim(r.skipped)}`
  if (r.broken) return `${yellow('scen')}  ${name}  ${yellow(`reference: ${r.reference.reason}`)}`
  const parts = r.candidates.map((c) => PAINT[c.verdict](`${c.target}:${c.verdict}`))
  const worst = ORDER.find((v) => r.candidates.some((c) => c.verdict === v)) ?? 'pass'
  const quirk = r.quirk ? `  ${dim(r.quirk.seen ? `reference quirk: ${r.quirk.text}` : 'reference quirk no longer seen')}` : ''
  return `${PAINT[worst](MARK[worst])}  ${name}  ${parts.join(' ')}${quirk}`
}

export function details(results: ScenarioResult[], verbose: boolean): string {
  const out: string[] = []
  for (const r of results) {
    for (const c of r.candidates) {
      if (c.verdict === 'skip' && !verbose) continue
      if (c.verdict === 'xpass') {
        out.push('', `${r.id}  ${dim(`on ${c.target}`)}`, `  ${red('xpas')}  Passes, but .ditto.yml says it fails ("${c.expected?.reason}"). Remove the entry.`)
        continue
      }
      const quiet = c.verdict === 'xfail' && !verbose
      const findings = quiet ? [] : c.findings.filter((f) => verbose || f.severity !== 'note')
      if (!findings.length && !(verbose && c.expected)) continue
      out.push('', `${r.id}  ${dim(`on ${c.target}`)}`)
      if (c.expected) out.push(`  ${dim(`expected ${c.expected.status}: ${c.expected.reason}${c.expected.bug ? ` (${c.expected.bug})` : ''}`)}`)
      for (const f of findings) {
        const mark = f.severity === 'fail' ? red('fail') : f.severity === 'drift' ? yellow('drft') : dim(f.accepted ? 'okay' : 'note')
        out.push(`  ${mark}  ${dim(`#${f.step + 1} ${f.label}`)}  ${f.detail}${f.accepted ? dim(`  accepted: ${f.accepted}`) : ''}`)
      }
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

export function summary(results: ScenarioResult[]): string {
  const ran = results.filter((r) => !r.skipped)
  const broken = ran.filter((r) => r.broken).length
  const names = [...new Set(ran.flatMap((r) => r.candidates.map((c) => c.target)))]
  const rows = names.map((name) => {
    const verdicts = ran.filter((r) => !r.broken).map((r) => r.candidates.find((c) => c.target === name)?.verdict)
    const counts = ORDER.slice()
      .reverse()
      .map((v) => [v, verdicts.filter((x) => x === v).length] as const)
      .filter(([v, n]) => n > 0 || v === 'pass' || v === 'fail')
    return `${name}: ${counts.map(([v, n]) => `${n} ${v}`).join(', ')}`
  })
  const tail = [`${ran.length} scenarios`, broken ? `${broken} disagree with the reference` : '', `${results.length - ran.length} skipped`].filter(Boolean)
  return ['', ...rows, dim(tail.join(', '))].join('\n')
}
