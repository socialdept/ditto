import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { carBlocks, differences } from './snapshot.ts'

/** A CAR file of raw blocks in the given order, with a header carBlocks skips by its length. */
function car(order: string[]) {
  const varint = (n: number) => {
    const out: number[] = []
    for (; n >= 0x80; n >>>= 7) out.push((n & 0x7f) | 0x80)
    return [...out, n]
  }
  const header = new TextEncoder().encode('header')
  const parts: number[] = [...varint(header.length), ...header]
  for (const text of order) {
    const data = new TextEncoder().encode(text)
    // CIDv1, raw codec, sha2-256.
    const cid = [0x01, 0x55, 0x12, 0x20, ...createHash('sha256').update(data).digest()]
    parts.push(...varint(cid.length + data.length), ...cid, ...data)
  }
  return Uint8Array.from(parts)
}

describe('carBlocks', () => {
  test('is the same for the same blocks in another order', () => {
    expect(carBlocks(car(['one', 'two', 'three']))).toBe(carBlocks(car(['three', 'one', 'two'])))
  })
  test('counts the blocks and changes when one differs', () => {
    const a = carBlocks(car(['one', 'two']))
    expect(a.startsWith('2 blocks ')).toBe(true)
    expect(a).not.toBe(carBlocks(car(['one', 'two!'])))
  })
})

describe('differences', () => {
  test('is empty for equal values', () => {
    expect(differences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([])
  })
  test('names each changed path with both values', () => {
    expect(differences({ a: { b: 1, c: 2 }, d: [1, 2] }, { a: { b: 1, c: 3 }, d: [1] })).toEqual(['a.c: 2 became 3', 'd.1: 2 became undefined'])
  })
})
