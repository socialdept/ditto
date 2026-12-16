// Builds a record of a lexicon's type with every field it defines filled in, optional ones included, with values its
// constraints accept. Refs are followed and unions take their first member, so a record also carries the lexicons it
// refers to, such as com.atproto.repo.strongRef and com.atproto.label.defs#selfLabels.

type Def = Record<string, unknown> & { type: string }
export type LexiconDoc = { id: string; defs: Record<string, Def> }

/** What a record needs from the account it is written to. */
export type FillContext = {
  did: string
  /** A blob ref the account uploaded, for blob fields. Blob fields are left out without one. */
  blob?: { ref: { $link: string }; mimeType: string; size: number; $type: 'blob' }
}

/** A CID of a small DAG-CBOR value, for cid fields. Its block need not exist anywhere. */
const CID = 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm'
const CID_LINK = 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy'
const TID = '3jzfcijpj2z2a'

/** How deep refs are followed for optional fields, which stops lexicons that refer to themselves. */
const MAX_DEPTH = 6

export class RecordFiller {
  constructor(
    private readonly lexicons: Record<string, LexiconDoc>,
    private readonly ctx: FillContext,
  ) {}

  /** A full record of the type, with its $type. */
  record(nsid: string): Record<string, unknown> {
    const main = this.def(nsid, 'main')
    if (main.type !== 'record') throw new Error(`${nsid} is not a record lexicon`)
    return { $type: nsid, ...(this.value(main.record as Def, nsid, 0, 'record') as Record<string, unknown>) }
  }

  /** The record key a record of the type is written at, or undefined to let the PDS pick a TID. */
  rkey(nsid: string): string | undefined {
    const key = (this.def(nsid, 'main').key as string | undefined) ?? 'any'
    if (key.startsWith('literal:')) return key.slice('literal:'.length)
    if (key === 'tid') return undefined
    if (key === 'nsid') return nsid
    return 'ditto'
  }

  /** Whether a record of the type has a blob field the account's blob can fill. */
  usesBlobs(nsid: string): boolean {
    const seen = new Set<string>()
    const walk = (v: unknown, self: string): boolean => {
      if (Array.isArray(v)) return v.some((x) => walk(x, self))
      if (!v || typeof v !== 'object') return false
      const o = v as Record<string, unknown>
      if (o.type === 'blob') return true
      const refs = o.type === 'ref' ? [o.ref as string] : o.type === 'union' ? (o.refs as string[]) : []
      for (const r of refs) {
        const [n, d] = this.split(r, self)
        if (!seen.has(`${n}#${d}`) && this.lexicons[n]?.defs[d]) {
          seen.add(`${n}#${d}`)
          if (walk(this.lexicons[n].defs[d], n)) return true
        }
      }
      return Object.values(o).some((x) => walk(x, self))
    }
    return walk(this.def(nsid, 'main'), nsid)
  }

  private split(ref: string, self: string): [string, string] {
    if (ref.startsWith('#')) return [self, ref.slice(1)]
    const [n, d] = ref.split('#')
    return [n!, d ?? 'main']
  }

  private def(nsid: string, name: string): Def {
    const d = this.lexicons[nsid]?.defs[name]
    if (!d) throw new Error(`${nsid}#${name} is not in the lexicons`)
    return d
  }

  /** A value for a field definition, or undefined to leave an optional field out. */
  private value(d: Def, self: string, depth: number, name: string): unknown {
    switch (d.type) {
      case 'object':
        return this.object(d, self, depth)
      case 'record': {
        // A ref to another record type holds a record of that type, with its $type.
        const v = this.object(d.record as Def, self, depth)
        return v && { $type: self, ...v }
      }
      case 'ref': {
        const [n, name2] = this.split(d.ref as string, self)
        const target = this.def(n, name2)
        // A ref to a token is a string holding the token's NSID.
        if (target.type === 'token') return name2 === 'main' ? n : `${n}#${name2}`
        return this.value(target, n, depth + 1, name)
      }
      case 'union': {
        const first = (d.refs as string[])[0]
        if (!first) return undefined
        const [n, name2] = this.split(first, self)
        const v = this.value(this.def(n, name2), n, depth + 1, name)
        return v && typeof v === 'object' ? { $type: name2 === 'main' ? n : `${n}#${name2}`, ...v } : v
      }
      case 'array': {
        const item = this.value(d.items as Def, self, depth + 1, name)
        if (item === undefined) return undefined
        const n = Math.max(1, (d.minLength as number | undefined) ?? 1)
        return Array.from({ length: Math.min(n, (d.maxLength as number | undefined) ?? n) }, () => item)
      }
      case 'string':
        return this.string(d, name)
      case 'integer':
        return this.integer(d)
      case 'boolean':
        return (d.const as boolean | undefined) ?? (d.default as boolean | undefined) ?? true
      case 'bytes':
        // The data model writes bytes as base64 without padding.
        return { $bytes: btoa(String.fromCharCode(...new Uint8Array(Math.max(1, (d.minLength as number | undefined) ?? 1)).fill(100))).replace(/=+$/, '') }
      case 'cid-link':
        return { $link: CID_LINK }
      case 'blob':
        return this.ctx.blob && this.accepts(d, this.ctx.blob.mimeType) ? this.ctx.blob : undefined
      case 'unknown':
        return { ditto: true }
      default:
        throw new Error(`${self}: no value for a ${d.type}`)
    }
  }

  private object(d: Def, self: string, depth: number): Record<string, unknown> | undefined {
    const required = new Set((d.required as string[] | undefined) ?? [])
    const out: Record<string, unknown> = {}
    for (const [key, prop] of Object.entries((d.properties as Record<string, Def>) ?? {})) {
      if (!required.has(key) && depth > MAX_DEPTH) continue
      const v = this.value(prop, self, depth, key)
      if (v === undefined) {
        if (required.has(key)) return undefined
        continue
      }
      out[key] = v
    }
    return out
  }

  private accepts(d: Def, mime: string): boolean {
    const accept = d.accept as string[] | undefined
    if (!accept?.length) return true
    return accept.some((a) => a === '*/*' || a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))))
  }

  private integer(d: Def): number {
    if (d.const !== undefined) return d.const as number
    if (Array.isArray(d.enum)) return d.enum[0] as number
    if (d.default !== undefined) return d.default as number
    const min = (d.minimum as number | undefined) ?? 0
    const max = (d.maximum as number | undefined) ?? Math.max(min, 1)
    return Math.min(Math.max(min, 1), max)
  }

  private string(d: Def, name: string): string {
    if (d.const !== undefined) return d.const as string
    if (Array.isArray(d.enum)) return d.enum[0] as string
    if (d.default !== undefined) return d.default as string
    if (Array.isArray(d.knownValues) && d.knownValues.length) return d.knownValues[0] as string
    switch (d.format) {
      case 'did':
      case 'at-identifier':
        return this.ctx.did
      case 'at-uri':
        return `at://${this.ctx.did}/app.bsky.feed.post/${TID}`
      case 'cid':
        return CID
      case 'datetime':
        return '2026-12-15T00:00:00.000Z'
      case 'handle':
        return 'ditto.example.com'
      case 'uri':
        return 'https://example.com/ditto'
      case 'language':
        return 'en'
      case 'tid':
        return TID
      case 'record-key':
        return 'self'
      case 'nsid':
        return 'com.example.ditto'
      case undefined:
        break
      default:
        throw new Error(`no value for a string of format ${d.format}`)
    }
    // A plain string of the field's name, padded or cut to its limits. Lengths are UTF-8 bytes or graphemes, which
    // agree for ASCII.
    const min = Math.max((d.minLength as number | undefined) ?? 0, (d.minGraphemes as number | undefined) ?? 0, 1)
    const max = Math.min((d.maxLength as number | undefined) ?? Infinity, (d.maxGraphemes as number | undefined) ?? Infinity)
    let s = `ditto ${name}`
    while (s.length < min) s += ' ditto'
    return s.slice(0, Math.max(min, Math.min(s.length, max)))
  }
}
