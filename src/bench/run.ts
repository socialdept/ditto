// The part of ditto bench that runs inside the network: for each PDS in turn, seed it, measure its data directory, and
// run every workload against it. ditto bench, on the host, adds what Docker saw of each PDS's CPU and memory.

import { operate } from '../operator.ts'
import type { Target } from '../targets.ts'
import { Client, type OpSummary } from './measure.ts'
import { SIZES } from './plan.ts'
import { seed } from './seed.ts'
import { WORKLOADS } from './workloads.ts'
import { runPlan, type PacedPlan } from './paced.ts'

export type BenchOptions = { size: string; workloads: string[]; seconds: number; concurrency: number; seed: string; /** A size of its own, in place of a named one. */ custom?: { accounts: number; records: number; whales: number[] }; /** A paced plan, run in place of the workloads. */ plan?: PacedPlan }

export type WindowResult = { name: string; startedAt: number; endedAt: number; ops: OpSummary[]; notes?: Record<string, number | string>; /** Why the workload stopped, when it could not run. */ failed?: string; skipped?: string }

export type TargetResult = {
  target: string
  service: string
  seed: { accounts: number; records: number; accountsSeconds: number; recordsSeconds: number; recordsPerSecond: number; startedAt: number; endedAt: number; ops: OpSummary[] }
  /** The data directory's size after seeding and after the workloads, in kilobytes. */
  dataKilobytes: { seeded?: number; end?: number }
  workloads: WindowResult[]
}

export type BenchResults = { options: BenchOptions; size: (typeof SIZES)[string]; startedAt: string; targets: TargetResult[] }

export async function benchRun(targets: Target[], options: BenchOptions, log = console.log, save: (r: BenchResults) => Promise<void> = async () => {}): Promise<BenchResults> {
  const size = options.custom ? { name: options.size, ...options.custom } : SIZES[options.size]
  if (!size) throw new Error(`No size named ${options.size}. Use ${Object.keys(SIZES).join(', ')}.`)
  const chosen = options.workloads.length ? WORKLOADS.filter((w) => options.workloads.includes(w.name)) : WORKLOADS
  const results: BenchResults = { options, size, startedAt: new Date().toISOString(), targets: [] }
  for (const target of targets) {
    const service = target.operator?.service ?? target.name
    const client = new Client(target.url)
    const measure = async () => (target.operator ? (await operate(target.operator, target.url, 'measure')).kilobytes : undefined)
    log(`\n${target.name}: seeding ${size.accounts.toLocaleString('en-US')} accounts and ${size.records.toLocaleString('en-US')} records (size ${size.name})`)
    const seedStarted = Date.now()
    const seeded = await seed(client, target.handleDomain, size, options.seed, (l) => log(l))
    const result: TargetResult = {
      target: target.name,
      service,
      seed: {
        accounts: seeded.accounts.length,
        records: seeded.records,
        accountsSeconds: Math.round(seeded.accountsMs / 100) / 10,
        recordsSeconds: Math.round(seeded.recordsMs / 100) / 10,
        recordsPerSecond: Math.round(seeded.records / (seeded.recordsMs / 1000)),
        startedAt: seedStarted,
        endedAt: Date.now(),
        ops: seeded.recorder.summary(),
      },
      dataKilobytes: { seeded: await measure() },
      workloads: [],
    }
    results.targets.push(result)
    await save(results)
    if (options.plan) {
      const operator = target.operator
      await runPlan(
        {
          client,
          stubs: target.stubs,
          handleDomain: target.handleDomain,
          accounts: seeded.accounts,
          seed: options.seed,
          log,
          setLimits: async (limits) => {
            if (!operator) throw new Error(`${target.name} has no operator, so its limits cannot change.`)
            const a = await operate(operator, target.url, 'limits', limits)
            if (!a.ok) throw new Error(`Setting limits failed: ${a.error}`)
            return a.steps
          },
        },
        options.plan,
        async (r) => {
          result.workloads.push(r)
          await save(results)
        },
      )
      result.dataKilobytes.end = await measure()
      await save(results)
      continue
    }
    for (const w of chosen) {
      log(`${target.name}: ${w.name} for ${options.seconds} s with ${options.concurrency} loops`)
      const started = Date.now()
      let outcome: Awaited<ReturnType<typeof w.run>>
      try {
        outcome = await w.run({ client, stubs: target.stubs, accounts: seeded.accounts, seed: options.seed, seconds: options.seconds, concurrency: options.concurrency })
      } catch (err) {
        const failed = err instanceof Error ? err.message : String(err)
        log(`  ${w.name} could not run: ${failed}`)
        result.workloads.push({ name: w.name, startedAt: started, endedAt: Date.now(), ops: [], failed })
        continue
      }
      const { recorder, notes } = outcome
      const ops = recorder.summary()
      for (const o of ops) log(`  ${o.op.padEnd(40)} ${String(o.perSecond).padStart(8)}/s  p50 ${o.p50} ms  p99 ${o.p99} ms${o.errors ? `  ${o.errors} errors ${JSON.stringify(o.errorStatuses)}${o.firstError ? ` (${o.firstError})` : ''}` : ''}`)
      if (notes) log(`  ${Object.entries(notes).map(([k, v]) => `${k}: ${v}`).join(', ')}`)
      result.workloads.push({ name: w.name, startedAt: recorder.startedAt, endedAt: recorder.endedAt, ops, ...(notes ? { notes } : {}) })
    }
    result.dataKilobytes.end = await measure()
    await save(results)
  }
  return results
}
