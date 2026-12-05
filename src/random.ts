/**
 * Values from a seed, for scenarios that send what the spec allows and the reference never sends. Each scenario gets
 * its own sequence from the run's seed and its id, so every target receives the same values and a failing run can be
 * replayed with --seed.
 */
export class Random {
  private a: number
  private b: number
  private c: number
  private d: number

  constructor(seed: string) {
    ;[this.a, this.b, this.c, this.d] = hash(seed)
    for (let i = 0; i < 12; i++) this.next()
  }

  /** A number from 0 up to 1, sfc32. */
  next() {
    this.a >>>= 0
    this.b >>>= 0
    this.c >>>= 0
    this.d >>>= 0
    const t = (this.a + this.b) | 0
    this.a = this.b ^ (this.b >>> 9)
    this.b = (this.c + (this.c << 3)) | 0
    this.c = (this.c << 21) | (this.c >>> 11)
    this.d = (this.d + 1) | 0
    const r = (t + this.d) | 0
    this.c = (this.c + r) | 0
    return (r >>> 0) / 4294967296
  }

  /** An integer from min to max, both included. */
  int(min: number, max: number) {
    return min + Math.floor(this.next() * (max - min + 1))
  }

  bool() {
    return this.next() < 0.5
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!
  }

  string(length: number, alphabet: string) {
    const chars = [...alphabet]
    return Array.from({ length }, () => this.pick(chars)).join('')
  }

  /** The same letters with each one's case picked at random, at least one changed when there is a letter to change. */
  mixCase(text: string) {
    const out = [...text].map((ch) => (this.bool() ? ch.toUpperCase() : ch.toLowerCase())).join('')
    if (out !== text || !/[a-z]/i.test(text)) return out
    const i = [...text].findIndex((ch) => /[a-z]/i.test(ch))
    return text.slice(0, i) + text[i]!.toUpperCase() + text.slice(i + 1)
  }

  /** A record key from every character the spec allows, not `.` or `..`. */
  rkey() {
    const key = this.string(this.int(1, 40), RKEY_CHARS)
    return key === '.' || key === '..' ? `${key}a` : key
  }

  /** A field name no lexicon is likely to use, never starting with `$`, which the data model reserves. */
  fieldName() {
    return this.pick(FIELD_PREFIXES) + this.string(this.int(1, 8), NAME_CHARS)
  }

  /**
   * A value the data model allows, as JSON: strings with any Unicode, integers within the safe range, booleans, null,
   * bytes as `$bytes`, and arrays and objects of them. Floats are left out, the data model has none.
   */
  value(depth = 2): unknown {
    const kinds = depth > 0 ? ['string', 'int', 'bool', 'null', 'bytes', 'array', 'object'] : ['string', 'int', 'bool', 'null', 'bytes']
    switch (this.pick(kinds)) {
      case 'string':
        return this.string(this.int(0, 24), TEXT_CHARS)
      case 'int':
        return this.pick([0, -1, 1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, this.int(-1_000_000, 1_000_000)])
      case 'bool':
        return this.bool()
      case 'null':
        return null
      case 'bytes':
        return { $bytes: Buffer.from(Array.from({ length: this.int(1, 16) }, () => this.int(0, 255))).toString('base64').replace(/=+$/, '') }
      case 'array':
        return Array.from({ length: this.int(0, 4) }, () => this.value(depth - 1))
      default:
        return this.fields(this.int(1, 4), depth - 1)
    }
  }

  /** An object of count fields with random names and values. */
  fields(count: number, depth = 2): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    while (Object.keys(out).length < count) out[this.fieldName()] = this.value(depth)
    return out
  }
}

const RKEY_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_:~'
const NAME_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const FIELD_PREFIXES = ['ditto', 'grease', 'x', 'futureField', 'zz']
/** Letters from several scripts, an emoji outside the Basic Multilingual Plane, a combining mark and plain ASCII. */
const TEXT_CHARS = 'abc XYZ 019 éñü ßøå 日本語 한국어 Ελληνικά العربية 🦋🧪 é \\"/\t'

/** Four 32-bit words from a string, cyrb128. */
function hash(text: string): [number, number, number, number] {
  let h1 = 1779033703
  let h2 = 3144134277
  let h3 = 1013904242
  let h4 = 2773480762
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i)
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067)
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233)
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213)
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179)
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
  h1 ^= h2 ^ h3 ^ h4
  h2 ^= h1
  h3 ^= h1
  h4 ^= h1
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0]
}

/** A new seed for a run, eight hex characters. */
export function newSeed() {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
}
