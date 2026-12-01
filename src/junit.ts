// JUnit XML, the format CI systems read for per-test results. One testsuite per target, one testcase per scenario.
// A spec failure and xpass are failures, and so is a difference from the compared target with failOnDifferences. skip
// and xfail are skipped, with the reason. drift and differences otherwise pass, with the findings in system-out so
// they stay visible.

import type { ScenarioResult } from './runner.ts'

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)

export function junit(results: ScenarioResult[], targets: string[], failOnDifferences = false): string {
  const suites = targets.map((name) => {
    let failures = 0
    let skipped = 0
    let time = 0
    const cases = results.map((r) => {
      const t = r.targets.find((x) => x.target === name)
      const seconds = (t?.ms ?? 0) / 1000
      time += seconds
      const head = `<testcase classname="${esc(r.suite)}" name="${esc(r.title)}" time="${seconds.toFixed(3)}"`
      const differences = (t?.comparison?.findings ?? []).map((f) => `#${f.step + 1} ${f.label}  differs from ${t!.comparison!.with}: ${f.detail}`)
      const lines = [...(t?.findings ?? []).map((f) => `#${f.step + 1} ${f.label}  ${f.detail}`), ...differences].join('\n')
      if (r.skipped || !t || t.verdict === 'skip') {
        skipped++
        return `${head}><skipped message="${esc(r.skipped ?? t?.expected?.reason ?? t?.reason ?? 'Skipped.')}"/></testcase>`
      }
      if (t.verdict === 'fail' || t.verdict === 'xpass') {
        failures++
        const message = t.verdict === 'xpass' ? `Expected to fail (${t.expected?.reason}), but passed. Remove the .ditto.yml entry.` : (t.findings.find((f) => f.severity === 'fail')?.detail ?? 'Failed.')
        return `${head}><failure message="${esc(message)}">${esc(lines)}</failure></testcase>`
      }
      if (failOnDifferences && t.comparison?.verdict === 'differs') {
        failures++
        return `${head}><failure message="${esc(`Differs from ${t.comparison.with}.`)}">${esc(lines)}</failure></testcase>`
      }
      if (t.verdict === 'xfail') {
        skipped++
        return `${head}><skipped message="${esc(`Known failure: ${t.expected?.reason ?? ''}`)}"/></testcase>`
      }
      return lines ? `${head}><system-out>${esc(lines)}</system-out></testcase>` : `${head}/>`
    })
    return `  <testsuite name="ditto ${esc(name)}" tests="${results.length}" failures="${failures}" skipped="${skipped}" time="${time.toFixed(3)}">\n    ${cases.join('\n    ')}\n  </testsuite>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ditto">\n${suites.join('\n')}\n</testsuites>\n`
}
