import { expect, test } from 'bun:test'
import { shortName } from './scenario.ts'

test('a handle name keeps up to 8 characters, and longer names that share them still differ', () => {
  expect(shortName('spaauth')).toBe('spaauth')
  expect(shortName('spanorea')).toBe('spanorea')
  const a = shortName('spanoread')
  const b = shortName('spanoreadm')
  expect(a).toHaveLength(8)
  expect(b).toHaveLength(8)
  expect(a).not.toBe(b)
  expect(shortName('spanoread')).toBe(a)
})
