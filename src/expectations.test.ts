import { expect, test } from 'bun:test'
import type { Finding } from './compare.ts'
import { baseline, parseExpectations, scenarioMatches } from './expectations.ts'
import { applyExpectations, type CandidateResult } from './runner.ts'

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
const result = (verdict: CandidateResult['verdict'], findings: Finding[]): CandidateResult => ({ target: 'c', outcome: 'passed', calls: [], ms: 0, verdict, findings })
const one = (yaml: string) => parse(yaml).expectations

test('differs forgives only the findings it matches', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: differs\n    reason: on purpose\n    match: { detail: "Error Unauthorized*" }')
  const used = new Set<any>()
  const r = applyExpectations(result('fail', [finding({ detail: 'Error Unauthorized, reference AuthMissing.' }), finding({ severity: 'drift', detail: 'Missing field x' })]), entries, used)
  expect(r.verdict).toBe('drift')
  expect(r.findings[0]).toMatchObject({ severity: 'note', accepted: 'on purpose' })
  expect(used.size).toBe(1)
})

test('a list of matches forgives any finding that matches one of them', () => {
  const entries = one('expectations:\n  - scenario: s\n    status: differs\n    reason: on purpose\n    match:\n      - detail: "Error Unauthorized*"\n      - detail: "Lexicon: Unauthorized*"')
  const r = applyExpectations(result('fail', [finding({ detail: 'Error Unauthorized, reference AuthMissing.' }), finding({ severity: 'drift', detail: 'Lexicon: Unauthorized is not declared' })]), entries, new Set())
  expect(r.verdict).toBe('pass')
  expect(r.expected).toMatchObject({ status: 'differs' })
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
