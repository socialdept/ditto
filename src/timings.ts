// Per-method response times, reference against each candidate. Medians and 95th percentiles over every call the run
// made, setup steps included. Firehose frames carry no time and are left out.

import type { ScenarioResult } from './runner.ts'

type Calls = { nsid: string; ms?: number }[]

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0
}

function byMethod(runs: Calls[]) {
  const m = new Map<string, number[]>()
  for (const calls of runs) for (const c of calls) if (c.ms) m.set(c.nsid, [...(m.get(c.nsid) ?? []), c.ms])
  return m
}

export function timings(results: ScenarioResult[], reference: string, candidates: string[]): string {
  const ref = byMethod(results.map((r) => r.reference.calls as Calls))
  const cands = candidates.map((name) => byMethod(results.map((r) => (r.candidates.find((c) => c.target === name)?.calls ?? []) as Calls)))
  const cell = (xs?: number[]) => (xs?.length ? `${Math.round(pct(xs, 50))} / ${Math.round(pct(xs, 95))}` : '-')
  const rows = [...ref.keys()].sort().map((nsid) => [nsid.replace(/^com\.atproto\./, ''), String(ref.get(nsid)!.length), cell(ref.get(nsid)), ...cands.map((c) => cell(c.get(nsid)))])
  const head = ['method', 'calls', reference, ...candidates]
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (r: string[]) => r.map((v, i) => (i < 1 ? v.padEnd(widths[i]!) : v.padStart(widths[i]!))).join('  ')
  return [`Response times in ms, median / 95th percentile`, '', line(head), ...rows.map(line)].join('\n')
}
