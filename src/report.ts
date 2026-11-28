import type { ScenarioResult } from './runner.ts'

const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: number) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s)
const red = paint(31)
const green = paint(32)
const yellow = paint(33)
const dim = paint(2)

export function line(r: ScenarioResult): string {
  const name = `${dim(r.suite)} ${r.title} ${dim(`(${r.kind})`)}`
  if (r.skipped) return `${dim('skip')}  ${name}  ${dim(r.skipped)}`
  if (r.broken) return `${yellow('scen')}  ${name}  ${yellow(`reference: ${r.reference.reason}`)}`
  const parts = r.candidates.map((c) => {
    const tag = `${c.target}:${c.verdict}`
    return c.verdict === 'pass' ? green(tag) : c.verdict === 'drift' ? yellow(tag) : red(tag)
  })
  const worst = r.candidates.some((c) => c.verdict === 'fail') ? red('fail') : r.candidates.some((c) => c.verdict === 'drift') ? yellow('drft') : green('pass')
  const quirk = r.quirk ? `  ${dim(r.quirk.seen ? `reference quirk: ${r.quirk.text}` : 'reference quirk no longer seen')}` : ''
  return `${worst}  ${name}  ${parts.join(' ')}${quirk}`
}

export function details(results: ScenarioResult[], verbose: boolean): string {
  const out: string[] = []
  for (const r of results) {
    for (const c of r.candidates) {
      const findings = c.findings.filter((f) => verbose || f.severity !== 'note')
      if (!findings.length) continue
      out.push('', `${r.suite} ${r.title}  ${dim(`on ${c.target}`)}`)
      for (const f of findings) {
        const mark = f.severity === 'fail' ? red('fail') : f.severity === 'drift' ? yellow('drft') : dim('note')
        out.push(`  ${mark}  ${dim(`#${f.step + 1} ${f.label}`)}  ${f.detail}`)
      }
    }
  }
  return out.join('\n')
}

export function summary(results: ScenarioResult[]): string {
  const ran = results.filter((r) => !r.skipped)
  const broken = ran.filter((r) => r.broken).length
  const names = [...new Set(ran.flatMap((r) => r.candidates.map((c) => c.target)))]
  const rows = names.map((name) => {
    const verdicts = ran.filter((r) => !r.broken).map((r) => r.candidates.find((c) => c.target === name)?.verdict)
    const count = (v: string) => verdicts.filter((x) => x === v).length
    return `${name}: ${count('pass')} pass, ${count('drift')} drift, ${count('fail')} fail`
  })
  const tail = [`${ran.length} scenarios`, broken ? `${broken} disagree with the reference` : '', `${results.length - ran.length} skipped`].filter(Boolean)
  return ['', ...rows, dim(tail.join(', '))].join('\n')
}
