import { describe, expect, test } from 'bun:test'
import { Random, newSeed } from './random.ts'

describe('Random', () => {
  test('the same seed gives the same values', () => {
    const a = new Random('abc:x')
    const b = new Random('abc:x')
    expect(Array.from({ length: 20 }, () => a.next())).toEqual(Array.from({ length: 20 }, () => b.next()))
    expect(new Random('abc:x').fields(5)).toEqual(new Random('abc:x').fields(5))
  })

  test('another seed gives other values', () => {
    expect(new Random('abc:x').next()).not.toBe(new Random('abc:y').next())
  })

  test('record keys use only the characters the spec allows', () => {
    const r = new Random('rkeys')
    for (let i = 0; i < 500; i++) {
      const key = r.rkey()
      expect(key).toMatch(/^[A-Za-z0-9.\-_:~]{1,512}$/)
      expect(key === '.' || key === '..').toBe(false)
    }
  })

  test('values hold no floats and no field names starting with $', () => {
    const r = new Random('values')
    const walk = (v: unknown): void => {
      if (typeof v === 'number') expect(Number.isSafeInteger(v)).toBe(true)
      else if (Array.isArray(v)) v.forEach(walk)
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
        if (k !== '$bytes') expect(k.startsWith('$')).toBe(false)
        walk(x)
      }
    }
    for (let i = 0; i < 200; i++) walk(r.value(3))
  })

  test('mixCase changes the case of at least one letter', () => {
    const r = new Random('case')
    for (let i = 0; i < 50; i++) {
      const out = r.mixCase('alice.test')
      expect(out.toLowerCase()).toBe('alice.test')
      expect(out).not.toBe('alice.test')
    }
  })

  test('a new seed is eight hex characters', () => {
    expect(newSeed()).toMatch(/^[0-9a-f]{8}$/)
  })
})
