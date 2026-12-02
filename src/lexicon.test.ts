import { expect, test } from 'bun:test'
import { checkResponse } from './lexicon.ts'

const error = (nsid: string, name: string) => checkResponse({ nsid, status: 400, error: name } as Parameters<typeof checkResponse>[0])

test('an error name a lexicon does not declare is drift, worded by whether it declares any', () => {
  expect(error('com.atproto.identity.updateHandle', 'HandleNotAvailable')).toEqual({
    kind: 'error-name',
    detail: 'HandleNotAvailable is not declared by com.atproto.identity.updateHandle, which declares no error names.',
  })
  expect(error('com.atproto.server.createAccount', 'Unauthorized')?.detail).toStartWith('Unauthorized is not declared by com.atproto.server.createAccount. Declared: InvalidHandle,')
  expect(error('com.atproto.server.createAccount', 'HandleNotAvailable')).toBeUndefined()
  expect(error('com.atproto.identity.updateHandle', 'InvalidRequest')).toBeUndefined()
})

test('a method outside the lexicons is drift, except under com.example, which scenarios use for made-up methods', () => {
  const ok = (nsid: string) => checkResponse({ nsid, status: 200, body: {} } as Parameters<typeof checkResponse>[0])
  expect(ok('org.example.unknown.method')?.kind).toBe('unknown-method')
  expect(ok('com.example.ditto.ping')).toBeUndefined()
})

test('auth errors from service tokens and space credentials need no declaration', () => {
  for (const error of ['BadJwtAudience', 'BadSpaceSignature', 'InvalidCredential']) {
    expect(checkResponse({ nsid: 'com.atproto.space.listRecords', kind: 'query', status: 401, contentType: 'application/json', body: { error }, error, headers: {}, ms: 1 })).toBeUndefined()
  }
})
