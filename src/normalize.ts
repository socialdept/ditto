// Replaces values that differ between two PDSes for no protocol reason (DIDs, CIDs, tokens, revisions, times, the
// PDS's own host) with numbered placeholders. Each transcript gets its own normalizer, and both see their values in
// the same order, so <did:1> on the reference lines up with <did:1> on the candidate.

const PATTERNS: [category: string, re: RegExp][] = [
  ['jwt', /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/],
  ['did', /^did:plc:[a-z2-7]{24}$/],
  ['did-key', /^did:key:z[1-9A-HJ-NP-Za-km-z]+$/],
  ['cid', /^b[a-z2-7]{50,}$/],
  ['datetime', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/],
]

const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/
/** Keys whose values are random per server: tokens, codes and revisions. */
const OPAQUE_KEYS = new Set(['sig', 'rev', 'repoRev', 'since', 'code', 'token', 'password', 'nonce', 'cursor', 'access_token', 'refresh_token', 'request_uri', 'jti', 'publicKeyMultibase'])
/** Keys that share a placeholder series, so a commit's since lines up with the rev it names. */
const CATEGORY: Record<string, string> = { since: 'rev', repoRev: 'rev', publicKeyMultibase: 'key' }
/** Number-valued keys that are per server, such as firehose sequence numbers. */
const OPAQUE_NUMBERS = new Set(['seq'])
/** Keys whose values only say when something happened. */
const TIME_KEYS = new Set(['createdAt', 'indexedAt', 'updatedAt', 'time'])

export class Normalizer {
  private seen = new Map<string, Map<string, number>>()
  /** Literal substrings replaced everywhere, longest first: hosts, handle domains, run-specific names. */
  private literals: [string, string][] = []

  constructor(literals: Record<string, string>) {
    for (const [value, placeholder] of Object.entries(literals)) if (value) this.literals.push([value, placeholder])
    this.literals.sort((a, b) => b[0].length - a[0].length)
  }

  private number(category: string, value: string) {
    let map = this.seen.get(category)
    if (!map) this.seen.set(category, (map = new Map()))
    if (!map.has(value)) map.set(value, map.size + 1)
    return `<${category}:${map.get(value)}>`
  }

  string(value: string, key?: string): string {
    if (key && TIME_KEYS.has(key)) return '<datetime>'
    for (const [category, re] of PATTERNS) {
      if (!re.test(value)) continue
      // Times and tokens are compared by kind only. Two tokens minted in the same second can be identical.
      return category === 'datetime' ? '<datetime>' : category === 'jwt' ? '<jwt>' : this.number(category, value)
    }
    if (key === 'rkey' || (key && OPAQUE_KEYS.has(key) && !value.startsWith('<'))) {
      if (key === 'rkey' && !TID.test(value)) return value
      return this.number(key === 'rkey' ? 'tid' : (CATEGORY[key] ?? key), value)
    }
    if (value.startsWith('at://')) return this.atUri(value)
    let out = value
    for (const [literal, placeholder] of this.literals) out = out.split(literal).join(placeholder)
    out = out.replace(/did:plc:[a-z2-7]{24}/g, (d) => this.number('did', d))
    return out
  }

  private atUri(uri: string) {
    const [authority, collection, rkey] = uri.slice(5).split('/')
    const parts = [this.string(authority ?? '')]
    if (collection) parts.push(collection)
    if (rkey) parts.push(TID.test(rkey) ? this.number('tid', rkey) : rkey)
    return `at://${parts.join('/')}`
  }

  value(v: unknown, key?: string): unknown {
    if (typeof v === 'string') return this.string(v, key)
    if (typeof v === 'number' && key && OPAQUE_NUMBERS.has(key)) return this.number(key, String(v))
    if (Array.isArray(v)) return v.map((item) => this.value(item, key))
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v).sort()) out[k] = this.value((v as Record<string, unknown>)[k], k)
      return out
    }
    return v
  }
}
