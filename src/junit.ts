// JUnit XML, the format CI systems read for per-test results. One testsuite per candidate, one testcase per scenario.
// fail, xpass and a broken scenario are failures. skip and xfail are skipped, with the reason. drift passes, with the
// findings in system-out so they stay visible.

import type { ScenarioResult } from './runner.ts'

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

export function junit(results: ScenarioResult[], candidates: string[]): string {
  const suites = candidates.map((name) => {
    let failures = 0
    let skipped = 0
    let time = 0
    const cases = results.map((r) => {
      const c = r.candidates.find((x) => x.target === name)
      const seconds = (c?.ms ?? 0) / 1000
      time += seconds
      const head = `<testcase classname="${esc(r.suite)}" name="${esc(r.title)}" time="${seconds.toFixed(3)}"`
      const lines = (c?.findings ?? []).map((f) => `#${f.step} ${f.label}  ${f.detail}`).join('\n')
      if (r.skipped || !c || c.verdict === 'skip') {
        skipped++
        return `${head}><skipped message="${esc(r.skipped ?? c?.expected?.reason ?? 'Skipped.')}"/></testcase>`
      }
      if (r.broken) {
        failures++
        return `${head}><failure message="${esc(`The reference disagrees with this scenario: ${r.reference.reason ?? ''}`)}"/></testcase>`
      }
      if (c.verdict === 'fail' || c.verdict === 'xpass') {
        failures++
        const message = c.verdict === 'xpass' ? `Expected to fail (${c.expected?.reason}), but passed. Remove the .ditto.yml entry.` : (c.findings.find((f) => f.severity === 'fail')?.detail ?? 'Failed.')
        return `${head}><failure message="${esc(message)}">${esc(lines)}</failure></testcase>`
      }
      if (c.verdict === 'xfail') {
        skipped++
        return `${head}><skipped message="${esc(`Known failure: ${c.expected?.reason ?? ''}`)}"/></testcase>`
      }
      return lines ? `${head}><system-out>${esc(lines)}</system-out></testcase>` : `${head}/>`
    })
    return `  <testsuite name="ditto ${esc(name)}" tests="${results.length}" failures="${failures}" skipped="${skipped}" time="${time.toFixed(3)}">\n    ${cases.join('\n    ')}\n  </testsuite>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ditto">\n${suites.join('\n')}\n</testsuites>\n`
}
