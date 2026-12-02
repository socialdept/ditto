import { expect, test } from 'bun:test'
import { compare, type Entry } from './compare.ts'
import { Normalizer } from './normalize.ts'

const did1 = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const did2 = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'

test('DIDs are numbered by first appearance', () => {
  const n = new Normalizer({})
  expect(n.value({ a: did1, b: did2, c: did1 })).toEqual({ a: '<did:1>', b: '<did:2>', c: '<did:1>' })
})

test('two servers line up after normalizing', () => {
  const ref = new Normalizer({ 'ref.test': '<handle-domain>', x1: '<run>' })
  const cand = new Normalizer({ 'cocoon.ref.test': '<handle-domain>', x1: '<run>' })
  const r = ref.value({ did: did1, handle: 'alicex1.ref.test', createdAt: '2026-11-28T01:00:00.000Z' })
  const c = cand.value({ did: did2, handle: 'alicex1.cocoon.ref.test', createdAt: '2026-11-28T01:00:05Z' })
  expect(r).toEqual(c)
})

test('tokens compare by kind and at:// URIs keep the collection', () => {
  const n = new Normalizer({})
  expect(n.string('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig')).toBe('<jwt>')
  expect(n.string(`at://${did1}/app.bsky.feed.post/3lbcdefghijk2`)).toBe('at://<did:1>/app.bsky.feed.post/<tid:1>')
  expect(n.string(`at://${did1}/app.bsky.actor.profile/self`)).toBe('at://<did:1>/app.bsky.actor.profile/self')
})

const entry = (e: Partial<Entry>): Entry => ({ label: 'x', nsid: 'x', status: 200, contentType: 'application/json', ...e })

test('compare reports status, error, missing and extra fields', () => {
  const findings = compare(
    [entry({ body: { a: 1, b: 2 } }), entry({ status: 400, error: 'InvalidRequest' })],
    [entry({ body: { a: 1, c: 3 } }), entry({ status: 401, error: 'Unauthorized' })],
  )
  expect(findings.map((f) => [f.severity, f.detail])).toEqual([
    ['drift', 'Missing field b, reference has 2.'],
    ['note', 'Extra field c (number).'],
    ['fail', 'Status 401, reference 400.'],
    ['fail', 'Error Unauthorized, reference InvalidRequest.'],
  ])
})

test('ignored paths are not compared', () => {
  expect(compare([entry({ body: { contact: { email: 'a' } }, ignore: ['contact'] })], [entry({ body: { contact: {} } })])).toEqual([])
})

test('a candidate that stops early fails', () => {
  expect(compare([entry({}), entry({ label: 'second' })], [entry({})])[0]).toMatchObject({ severity: 'fail', label: 'second' })
})

test('the keys in a DID document are numbered in order, since each PDS makes its own', () => {
  const doc = (a: string, b: string) => ({ verificationMethod: [{ id: '#atproto', publicKeyMultibase: a }, { id: '#atproto_kem', publicKeyMultibase: b }] })
  const ref = new Normalizer({}).value(doc('zQ3shAAA', 'zDnaeBBB'))
  const candidate = new Normalizer({}).value(doc('zQ3shCCC', 'zDnaeDDD'))
  expect(candidate).toEqual(ref)
  expect(JSON.stringify(ref)).toContain('<key:2>')
})
