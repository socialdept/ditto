import { describe, expect, test } from 'bun:test'
import type { Finding } from './compare.ts'
import { baseline, parseExpectations, scenarioMatches } from './expectations.ts'
import { applyExpectations, type TargetResult } from './runner.ts'

const parse = (yaml: string) => parseExpectations(yaml, '.ditto.yml')

test('entries need a scenario, a known status and a reason', () => {
  expect(() => parse('expectations:\n  - status: fail\n    reason: x')).toThrow('needs a scenario')
  expect(() => parse('expectations:\n  - scenario: a.b\n    status: xfail\n    reason: x')).toThrow('has status "xfail"')
  expect(() => parse('expectations:\n  - scenario: a.b\n    status: fail')).toThrow('needs a reason')
  expect(() => parse('expectations:\n  - scenario: a.*.c\n    status: fail\n    reason: x')).toThrow('may only end in *')
  expect(() => parse('expectations:\n  - scenario: a.b\n    status: skip\n    reason: x\n    match: { label: y }')).toThrow('skip cannot have a match')
  expect(parse('# nothing yet\n').expectations).toEqual([])
})

test('patterns match ids exactly or by a trailing *', () => {
  expect(scenarioMatches('repo.blobs.*', 'repo.blobs.upload')).toBe(true)
  expect(scenarioMatches('repo.blobs', 'repo.blobs.upload')).toBe(false)
  expect(scenarioMatches('repo.blobs.upload', 'repo.blobs.upload')).toBe(true)
})

const finding = (f: Partial<Finding>): Finding => ({ severity: 'fail', step: 0, label: 'x', detail: 'd', ...f })
const result = (verdict: TargetResult['verdict'], findings: Finding[], differences?: Finding[]): TargetResult => ({
  target: 'c',
  outcome: 'passed',
  calls: [],
  ms: 0,
  verdict,
  findings,
  ...(differences ? { comparison: { with: 'bluesky', verdict: 'differs' as const, findings: differences } } : {}),
})
const one = (yaml: string) => parse(yaml).expectations

test('differs forgives only the differences it matches', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: differs\n    reason: on purpose\n    match: { detail: "Error Unauthorized*" }')
  const used = new Set<any>()
  const r = applyExpectations(result('pass', [], [finding({ detail: 'Error Unauthorized, reference AuthMissing.' }), finding({ severity: 'drift', detail: 'Missing field x' })]), entries, used)
  expect(r.verdict).toBe('pass')
  expect(r.comparison?.verdict).toBe('differs')
  expect(r.comparison?.findings[0]).toMatchObject({ severity: 'note', accepted: 'on purpose' })
  expect(used.size).toBe(1)
})

test('a list of matches forgives spec drift and differences that match one of them', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: differs\n    reason: on purpose\n    match:\n      - detail: "Error Unauthorized*"\n      - detail: "Lexicon: Unauthorized*"')
  const r = applyExpectations(result('drift', [finding({ severity: 'drift', detail: 'Lexicon: Unauthorized is not declared' })], [finding({ detail: 'Error Unauthorized, reference AuthMissing.' })]), entries, new Set())
  expect(r.verdict).toBe('pass')
  expect(r.comparison?.verdict).toBe('same')
  expect(r.expected).toMatchObject({ status: 'differs' })
})

test('differs never forgives a spec failure', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: differs\n    reason: on purpose')
  const r = applyExpectations(result('fail', [finding({ label: 'expectation', detail: 'expected 401, got 400' })]), entries, new Set())
  expect(r.verdict).toBe('fail')
})

test('baseline round-trips a list of matches', () => {
  const existing = parse('expectations:\n  - scenario: s\n    status: differs\n    reason: r\n    match: [{ label: a }, { detail: b }]')
  expect(parse(baseline(existing, [], '2026-11-28')).expectations[0]!.match).toEqual([{ label: 'a' }, { detail: 'b' }])
})

test('a fail entry turns a failure into xfail, and a pass into xpass', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: fail\n    reason: not built')
  expect(applyExpectations(result('fail', [finding({})]), entries, new Set()).verdict).toBe('xfail')
  expect(applyExpectations(result('pass', []), entries, new Set()).verdict).toBe('xpass')
})

test('a fail entry with a match leaves a different failure as a failure', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: fail\n    reason: no validation\n    match: { label: "com.atproto.repo.createRecord" }')
  const r = applyExpectations(result('fail', [finding({ label: 'com.atproto.repo.getRecord' })]), entries, new Set())
  expect(r.verdict).toBe('fail')
})

test('baseline keeps existing entries and adds the missing ones', () => {
  const existing = parse('expectations:\n  - scenario: repo.*\n    status: differs\n    reason: on purpose')
  const text = baseline(existing, ['repo.records.x', 'server.sessions.y'], '2026-11-28')
  const again = parse(text)
  expect(again.expectations.map((e) => [e.scenario, e.status])).toEqual([
    ['repo.*', 'differs'],
    ['server.sessions.y', 'fail'],
  ])
})

describe('mail.codes', () => {
  test('takes one pattern or a list', () => {
    expect(parseExpectations('mail:\n  codes: "[A-Z]{6}"\n', 'x').codes).toEqual(['[A-Z]{6}'])
    expect(parseExpectations('mail:\n  codes: ["a", "b"]\n', 'x').codes).toEqual(['a', 'b'])
    expect(parseExpectations('expectations: []\n', 'x').codes).toBeUndefined()
  })

  test('refuses an invalid pattern and unknown keys', () => {
    expect(() => parseExpectations('mail:\n  codes: "[A-Z"\n', 'x')).toThrow('invalid regular expression')
    expect(() => parseExpectations('mail:\n  code: "a"\n', 'x')).toThrow('unknown keys code')
    expect(() => parseExpectations('mails: {}\n', 'x')).toThrow('unknown keys mails')
  })

  test('a baseline keeps the patterns', () => {
    const existing = parseExpectations('mail:\n  codes: ["\\\\b[A-Z0-9]{6}-[A-Z0-9]{6}\\\\b"]\n', 'x')
    const again = parseExpectations(baseline(existing, ['a.b'], '2026-11-28'), 'x')
    expect(again.codes).toEqual(existing.codes!)
    expect(again.expectations.map((e) => e.scenario)).toEqual(['a.b'])
  })
})

test('baseline keeps the rest of the file as written', () => {
  const text = `# Header\n\noauth:\n  # The forms.\n  sign-in:\n    steps:\n      - get: '{oauth.authorize_url}'\n\nexpectations:\n  - scenario: a.b\n    status: fail\n    reason: known\n\n# Mail last.\nmail:\n  codes: ['x']\n`
  const out = baseline(parse(text), ['c.d'], '2026-11-28')
  expect(out).toContain("oauth:\n  # The forms.\n  sign-in:\n    steps:\n      - get: '{oauth.authorize_url}'")
  expect(out).toContain('# Mail last.\nmail:')
  expect(parse(out).expectations.map((e) => e.scenario)).toEqual(['a.b', 'c.d'])
  expect(parse(out).codes).toEqual(['x'])
})

test('a fail entry does not cover drift', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: fail\n    reason: answers 500')
  const drift = finding({ severity: 'drift', detail: 'Lexicon: HandleNotAvailable is not declared' })
  expect(applyExpectations(result('drift', [drift]), entries, new Set()).verdict).toBe('xpass')
  const matched = one('expectations:\n  - scenario: s\n    status: fail\n    reason: answers 500\n    match: { detail: "Lexicon*" }')
  expect(applyExpectations(result('fail', [drift, finding({ detail: 'expected 400, got 500' })]), matched, new Set()).verdict).toBe('fail')
})
