import { expect, test } from 'bun:test'
import { failed, specFindings, type ScenarioResult, type TargetResult, type TargetRun } from './runner.ts'

const run = (r: Partial<TargetRun>): TargetRun => ({ target: 'c', outcome: 'passed', calls: [], ms: 0, ...r })
const call = (lexicon?: { kind: 'output' | 'error-name' | 'unknown-method'; detail: string }) => ({ label: 'x', nsid: 'a.b.c', status: 200, contentType: 'application/json', ...(lexicon ? { lexicon } : {}) })

test('a broken check and a refused output are spec failures, other lexicon findings are drift', () => {
  const findings = specFindings(run({ outcome: 'failed', reason: 'expected 401, got 400', calls: [call({ kind: 'output', detail: 'bad' }), call({ kind: 'error-name', detail: 'undeclared' }), call()] }))
  expect(findings.map((f) => [f.severity, f.label])).toEqual([
    ['fail', 'expectation'],
    ['fail', 'x'],
    ['drift', 'x'],
  ])
  expect(specFindings(run({}))).toEqual([])
})

const scenario = (targets: Partial<TargetResult>[]): ScenarioResult => ({
  id: 's',
  suite: 'a',
  title: 't',
  kind: 'sad',
  targets: targets.map((t) => ({ target: 'c', outcome: 'passed', calls: [], ms: 0, verdict: 'pass', findings: [], ...t })),
})

test('only the targets under test decide the run', () => {
  const results = [scenario([{ target: 'cocoon' }, { target: 'bluesky', verdict: 'fail' }])]
  expect(failed(results, ['cocoon'])).toBe(false)
  expect(failed(results, ['cocoon', 'bluesky'])).toBe(true)
  expect(failed([scenario([{ target: 'cocoon', verdict: 'xpass' }])], ['cocoon'])).toBe(true)
})

test('a difference fails the run only when asked to', () => {
  const results = [scenario([{ target: 'cocoon', comparison: { with: 'bluesky', verdict: 'differs', findings: [] } }])]
  expect(failed(results, ['cocoon'])).toBe(false)
  expect(failed(results, ['cocoon'], true)).toBe(true)
})

test('a scenario that calls skip is skipped on that target with its reason, and compares as a note', async () => {
  const { run: runAll } = await import('./runner.ts')
  const { suite, happy } = await import('./scenario.ts')
  const target = (name: string) => ({ name, url: `http://${name}.invalid:3000`, handleDomain: `${name}.test` })
  const [bluesky, cocoon] = [target('bluesky'), target('cocoon')]
  const skipOn = (name: string) =>
    suite('a', [
      happy('t', async (t) => {
        if (t.target.name === name) t.skip('The limit is too large to test.')
      }),
    ]).scenarios

  const candidateSkips = (await runAll(skipOn('cocoon'), [bluesky, cocoon], { compareWith: bluesky })).results[0]!
  const [base, candidate] = candidateSkips.targets
  expect([base!.verdict, candidate!.verdict]).toEqual(['pass', 'skip'])
  expect(candidate!.reason).toBe('The limit is too large to test.')
  expect(failed([candidateSkips], ['cocoon'])).toBe(false)

  const baseSkips = (await runAll(skipOn('bluesky'), [bluesky, cocoon], { compareWith: bluesky })).results[0]!
  const ran = baseSkips.targets[1]!
  expect(ran.verdict).toBe('pass')
  expect(ran.comparison?.verdict).toBe('same')
  expect(ran.comparison?.findings.map((f) => [f.severity, f.detail])).toEqual([['note', 'bluesky skipped this scenario: The limit is too large to test.']])
})
