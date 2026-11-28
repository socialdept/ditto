// Compares a candidate's normalized transcript with the reference's, call by call.

export type Severity = 'fail' | 'drift' | 'note'

export type Finding = { severity: Severity; step: number; label: string; path?: string; detail: string }

export type Entry = {
  label: string
  nsid: string
  status: number
  contentType: string
  error?: string
  message?: string
  body?: unknown
  /** Byte length when the body was not JSON. */
  bytes?: number
  /** Body paths that are allowed to differ, such as "contact" or "links". */
  ignore?: string[]
  setup?: boolean
}

export function compare(reference: Entry[], candidate: Entry[]): Finding[] {
  const findings: Finding[] = []
  const n = Math.max(reference.length, candidate.length)
  for (let i = 0; i < n; i++) {
    const r = reference[i]
    const c = candidate[i]
    const label = r?.label ?? c!.label
    if (!r) {
      findings.push({ severity: 'note', step: i, label, detail: 'The candidate made a call the reference did not reach.' })
      continue
    }
    if (!c) {
      findings.push({ severity: 'fail', step: i, label, detail: 'The candidate stopped before this call.' })
      continue
    }
    if (r.status !== c.status) {
      findings.push({ severity: 'fail', step: i, label, detail: `Status ${c.status}, reference ${r.status}.` })
    }
    if (r.error !== c.error) {
      findings.push({ severity: 'fail', step: i, label, detail: `Error ${c.error ?? 'none'}, reference ${r.error ?? 'none'}.` })
    } else if (r.message !== c.message && r.message && c.message) {
      findings.push({ severity: 'note', step: i, label, detail: `Message "${c.message}", reference "${r.message}".` })
    }
    if (!r.setup && r.contentType !== c.contentType) {
      findings.push({ severity: 'drift', step: i, label, detail: `Content type ${c.contentType || 'none'}, reference ${r.contentType || 'none'}.` })
    }
    if (r.status < 400 && c.status < 400 && !r.setup) {
      const ignore = new Set(r.ignore ?? [])
      diff(r.body, c.body, '', ignore, (path, severity, detail) => findings.push({ severity, step: i, label, path, detail }))
    }
  }
  return findings
}

function kindOf(v: unknown) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

function diff(r: unknown, c: unknown, path: string, ignore: Set<string>, report: (path: string, s: Severity, d: string) => void) {
  if (path && ignore.has(path.replace(/\[\d+\]/g, '[]'))) return
  const rk = kindOf(r)
  const ck = kindOf(c)
  if (rk !== ck) {
    if (rk === 'undefined') report(path, 'note', `Extra field ${path} (${ck}).`)
    else if (ck === 'undefined') report(path, 'drift', `Missing field ${path}, reference has ${preview(r)}.`)
    else report(path, 'drift', `${path || 'Body'} is ${ck}, reference ${rk}.`)
    return
  }
  if (rk === 'array') {
    const ra = r as unknown[]
    const ca = c as unknown[]
    if (ra.length !== ca.length) report(path, 'drift', `${path || 'Body'} has ${ca.length} items, reference ${ra.length}.`)
    for (let i = 0; i < Math.min(ra.length, ca.length); i++) diff(ra[i], ca[i], `${path}[${i}]`, ignore, report)
    return
  }
  if (rk === 'object') {
    const ro = r as Record<string, unknown>
    const co = c as Record<string, unknown>
    for (const key of new Set([...Object.keys(ro), ...Object.keys(co)])) {
      diff(ro[key], co[key], path ? `${path}.${key}` : key, ignore, report)
    }
    return
  }
  if (r !== c) report(path, 'drift', `${path || 'Body'} is ${preview(c)}, reference ${preview(r)}.`)
}

function preview(v: unknown) {
  const s = JSON.stringify(v)
  return s && s.length > 80 ? `${s.slice(0, 77)}...` : s
}
