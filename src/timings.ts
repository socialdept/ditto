// Per-method response times for each target. Medians and 95th percentiles over every call the run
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

export function timings(results: ScenarioResult[], targets: string[]): string {
  const per = targets.map((name) => byMethod(results.map((r) => (r.targets.find((t) => t.target === name)?.calls ?? []) as Calls)))
  const methods = new Map<string, number>()
  for (const m of per) for (const [nsid, xs] of m) methods.set(nsid, Math.max(methods.get(nsid) ?? 0, xs.length))
  const cell = (xs?: number[]) => (xs?.length ? `${Math.round(pct(xs, 50))} / ${Math.round(pct(xs, 95))}` : '-')
  const rows = [...methods.keys()].sort().map((nsid) => [nsid.replace(/^com\.atproto\./, ''), String(methods.get(nsid)), ...per.map((m) => cell(m.get(nsid)))])
  const head = ['method', 'calls', ...targets]
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (r: string[]) => r.map((v, i) => (i < 1 ? v.padEnd(widths[i]!) : v.padStart(widths[i]!))).join('  ')
  return [`Response times in ms, median / 95th percentile`, '', line(head), ...rows.map(line)].join('\n')
}
