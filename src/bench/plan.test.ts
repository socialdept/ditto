import { describe, expect, test } from 'bun:test'
import { Random } from '../random.ts'
import { collectionAt, MIX, planAccounts, rkeyAt, SIZES, tid } from './plan.ts'

describe('planAccounts', () => {
  test('gives every record to an account, the whales their counts, and every account at least one', () => {
    for (const size of [SIZES.tiny!, SIZES.S!]) {
      const plan = planAccounts(size, 'seed')
      expect(plan).toHaveLength(size.accounts)
      expect(plan.reduce((a, p) => a + p.records, 0)).toBe(size.records)
      expect(plan.filter((p) => p.whale).map((p) => p.records)).toEqual(size.whales)
      expect(Math.min(...plan.map((p) => p.records))).toBeGreaterThanOrEqual(1)
    }
  })

  test('is the same for the same seed and differs for another', () => {
    expect(planAccounts(SIZES.S!, 'a')).toEqual(planAccounts(SIZES.S!, 'a'))
    expect(planAccounts(SIZES.S!, 'a')).not.toEqual(planAccounts(SIZES.S!, 'b'))
  })

  test('has a long tail: the largest tenth of the other accounts holds a large share', () => {
    const rest = planAccounts(SIZES.S!, 'seed').filter((p) => !p.whale).map((p) => p.records).sort((a, b) => b - a)
    const top = rest.slice(0, rest.length / 10).reduce((a, b) => a + b, 0)
    expect(top / rest.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.35)
  })
})

describe('record keys', () => {
  test('are valid TIDs that sort by index', () => {
    const keys = [0, 1, 2, 500, 99_999].map((i) => rkeyAt(7, i))
    for (const k of keys) expect(k).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/)
    expect([...keys].sort()).toEqual(keys)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('tid encodes the time and the clock id', () => {
    expect(tid(0, 0)).toBe('2222222222222')
    expect(tid(0, 1)).toBe('2222222222223')
  })
})

test('collections follow the mix', () => {
  const rand = new Random('mix')
  const counts = new Map<string, number>()
  for (let i = 0; i < 100_000; i++) {
    const c = collectionAt(rand)
    counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  for (const m of MIX) expect(Math.abs((counts.get(m.collection) ?? 0) / 100_000 - m.share)).toBeLessThan(0.01)
})
