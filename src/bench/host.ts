// ditto bench on the host: starts the ci network with the candidate and a Bluesky PDS, both held to the same CPU and
// memory limits, runs src/bench/run.ts in a container on it, samples each PDS's CPU and memory from Docker meanwhile,
// and writes the results. The Bluesky PDS is the plain release image, without the libfaketime ditto ci builds into it.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { CONTROL_DIR, containerId, down, logs, operateOn, targets as ciTargets, up, type Network } from '../ci.ts'
import { docker } from '../docker.ts'
import { serveOperator } from '../operator.ts'
import type { Target } from '../targets.ts'
import type { BenchOptions, BenchResults, TargetResult } from './run.ts'

/** The Bluesky PDS image ditto ci pins for its partner, so the bench times the same release ditto checks against. */
export async function blueskyImage(compose = join(import.meta.dir, '../../ci/compose.yml')): Promise<string> {
  const image = (await Bun.file(compose).text()).match(/^\s*image:\s*(ghcr\.io\/bluesky-social\/pds:\S+)/m)?.[1]
  if (!image) throw new Error(`No Bluesky PDS image in ${compose}`)
  return image
}
const BUN_IMAGE = 'oven/bun:1.3.14-alpine'
const HANDOFF = 'reports/.bench.json'

export type HostOptions = BenchOptions & { image?: string; env: Record<string, string>; cpus: string; memory: string; keep: boolean; json?: string; /** Leave out the Bluesky PDS, to compare against an earlier run's results. */ candidateOnly?: boolean }

/** A service's CPU time so far, in microseconds, and its memory, at a moment. */
type Sample = { at: number; service: string; cpuUsec: number; memMB: number; /** Memory the processes hold, without the page cache. */ anonMB: number }

export async function bench(root: string, file: string, opts: HostOptions): Promise<number> {
  let net: Network | undefined
  let stopOperator: (() => Promise<void>) | undefined
  let stopStats: (() => Promise<Sample[]>) | undefined
  const dir = await mkdtemp(join(tmpdir(), 'ditto-bench-'))
  let finishing: Promise<number> | undefined
  const finish = (code: number) =>
    (finishing ??= (async () => {
      await stopStats?.()
      await stopOperator?.()
      if (net) {
        await docker(['rm', '-f', `${net.project}-run`])
        if (code !== 0) {
          const path = join(root, `reports/${net.project}.log`)
          await logs(net, path)
          console.log(`Service logs written to ${path}`)
        }
        if (opts.keep) console.log(`${net.project} is still running. Remove it with: docker compose -p ${net.project} down -v`)
        else await down(net)
      }
      await rm(dir, { recursive: true, force: true })
      return code
    })())
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (finishing) return
      console.log(`\nStopped. Removing ${net?.project ?? 'the network'}.`)
      void finish(130).then((c) => process.exit(c))
    })
  }

  try {
    // Both PDSes get the same limits. YAML strings, so JSON quoting is enough.
    const limits = `    cpus: ${JSON.stringify(opts.cpus)}\n    mem_limit: ${JSON.stringify(opts.memory)}\n`
    const override = join(dir, 'bench.yml')
    // The Bluesky PDS as the candidate runs its plain release image too: the ci build adds libfaketime, which reads a
    // file on every clock call and would be timed with it.
    const plain = basename(file) === 'bluesky.yml' ? `    build: !reset null\n    image: ${opts.image ?? (await blueskyImage())}\n` : ''
    await Bun.write(override, `services:\n  ref:\n    build: !reset null\n    image: ${await blueskyImage()}\n${limits}  candidate:\n${plain}${limits}`)
    net = await up(file, opts.image, !opts.candidateOnly, opts.env, [override])
    const file_ = await ciTargets(net)
    const order = [...(opts.candidateOnly ? [] : ['bluesky']), ...file_.targets.filter((t) => (opts.candidateOnly || t.name !== 'bluesky') && t.name !== file_.partner).map((t) => t.name)]
    const chosen = order.map((n) => file_.targets.find((t) => t.name === n)).filter((t): t is Target => !!t).map(({ expectationSet: _, ...t }) => t)
    const network = net
    stopOperator = serveOperator(network.controlDir, (req) => operateOn(network, req))
    stopStats = sampleStats(net, chosen.map((t) => t.operator?.service ?? t.name))

    console.log(`Bench at size ${opts.size}, ${opts.cpus} CPUs and ${opts.memory} of memory for each PDS, seed ${opts.seed}`)
    await mkdir(join(root, 'reports'), { recursive: true })
    const proc = Bun.spawn(
      ['docker', 'run', '--rm', '-i', '--name', `${net.project}-run`, '--network', net.network, '-v', `${root}:/ditto`, '-v', `${net.controlDir}:${CONTROL_DIR}`, '-w', '/ditto', '-e', 'DITTO_TARGETS', '-e', 'DITTO_BENCH', BUN_IMAGE, 'bun', 'src/cli.ts', 'bench-run'],
      { env: { ...process.env, DITTO_TARGETS: JSON.stringify({ targets: chosen }), DITTO_BENCH: JSON.stringify(opts satisfies BenchOptions) }, stdio: ['inherit', 'inherit', 'inherit'] },
    )
    const code = await proc.exited
    const samples = (await stopStats()) ?? []
    stopStats = undefined
    // A run that stopped partway still leaves what it finished, saved after every step.
    const saved = Bun.file(join(root, HANDOFF))
    if (code !== 0 && !(await saved.exists())) return await finish(code)
    if (!chosen.length) {
      console.error('No PDS was left to bench.')
      return await finish(1)
    }

    const results = (await saved.json()) as BenchResults
    await rm(join(root, HANDOFF), { force: true })
    const withStats = { ...results, cpus: opts.cpus, memory: opts.memory, image: opts.image, targets: results.targets.map((t) => attachStats(t, samples)) }
    const stamp = results.startedAt.replace(/[:.]/g, '-').slice(0, 19)
    const jsonPath = opts.json ?? join(root, `reports/bench-${opts.size}-${stamp}.json`)
    const mdPath = jsonPath.replace(/\.json$/, '.md')
    await Bun.write(jsonPath, JSON.stringify(withStats, null, 2))
    await Bun.write(mdPath, markdown(withStats))
    console.log(`\n${markdown(withStats)}`)
    console.log(`Results written to ${jsonPath} and ${mdPath}`)
    return await finish(code)
  } catch (err) {
    net ??= (err as { network?: Network }).network
    console.error((err as Error).message)
    return finish(1)
  }
}

/**
 * Samples each service's CPU time and memory, with and without the page cache, from its cgroup every second until stopped. docker stats is not used, since
 * on Docker Desktop it reads above a container's CPU limit.
 */
function sampleStats(net: Network, services: string[]): () => Promise<Sample[]> {
  const samples: Sample[] = []
  let stopped = false
  const loop = (async () => {
    const ids = await Promise.all(services.map(async (s) => [s, await containerId(net, s)] as const))
    while (!stopped) {
      await Promise.all(
        ids.map(async ([service, id]) => {
          const res = await docker(['exec', id, 'cat', '/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/memory.stat', '/sys/fs/cgroup/memory.current'])
          const text = new TextDecoder().decode(res.out)
          const usec = /usage_usec (\d+)/.exec(text)?.[1]
          const anon = /^anon (\d+)$/m.exec(text)?.[1]
          const mem = text.trim().split('\n').pop()
          if (usec && anon && mem && /^\d+$/.test(mem)) samples.push({ at: Date.now(), service, cpuUsec: Number(usec), memMB: Number(mem) / 1048576, anonMB: Number(anon) / 1048576 })
        }),
      )
      await Bun.sleep(1000)
    }
  })()
  return async () => {
    stopped = true
    await loop
    return samples
  }
}

type Usage = { cpuAvg: number; cpuMax: number; memAvgMB: number; memMaxMB: number; anonMaxMB: number }

/** CPU as a percentage of one core, from the CPU time used between samples, and memory, over a window. */
function usage(samples: Sample[], service: string, from: number, to: number): Usage | undefined {
  const s = samples.filter((x) => x.service === service && x.at >= from && x.at <= to)
  if (s.length < 2) return undefined
  const pct = (a: Sample, b: Sample) => ((b.cpuUsec - a.cpuUsec) / 1000 / (b.at - a.at)) * 100
  const steps = s.slice(1).map((b, i) => pct(s[i]!, b))
  return { cpuAvg: Math.round(pct(s[0]!, s[s.length - 1]!)), cpuMax: Math.round(Math.max(...steps)), memAvgMB: Math.round(s.reduce((a, x) => a + x.memMB, 0) / s.length), memMaxMB: Math.round(Math.max(...s.map((x) => x.memMB))), anonMaxMB: Math.round(Math.max(...s.map((x) => x.anonMB))) }
}

function attachStats(t: TargetResult, samples: Sample[]) {
  return {
    ...t,
    seed: { ...t.seed, usage: usage(samples, t.service, t.seed.startedAt, t.seed.endedAt) },
    workloads: t.workloads.map((w) => ({ ...w, usage: usage(samples, t.service, w.startedAt, w.endedAt) })),
  }
}

type Reported = Omit<BenchResults, 'targets'> & { cpus: string; memory: string; image?: string; targets: ReturnType<typeof attachStats>[] }

/** The results as Markdown tables, one per workload, the targets side by side. */
export function markdown(r: Reported): string {
  const names = r.targets.map((t) => t.target)
  const out: string[] = []
  out.push(`# Bench at size ${r.size.name}`, '')
  out.push(`${r.size.accounts.toLocaleString('en-US')} accounts, ${r.size.records.toLocaleString('en-US')} records, whales of ${r.size.whales.map((w) => w.toLocaleString('en-US')).join(', ')} records. Each PDS had ${r.cpus} CPUs and ${r.memory} of memory. ${r.options.seconds} s per workload with ${r.options.concurrency} loops. Seed ${r.options.seed}. Candidate image: ${r.image ?? 'the candidate file\'s default'}.`, '')
  out.push('## Seeding', '', `| | ${names.join(' | ')} |`, `| --- |${names.map(() => ' --- |').join('')}`)
  const row = (label: string, f: (t: Reported['targets'][number]) => string | number | undefined) => out.push(`| ${label} | ${r.targets.map((t) => f(t) ?? '').join(' | ')} |`)
  row('Accounts created, s', (t) => t.seed.accountsSeconds)
  row('Records written, s', (t) => t.seed.recordsSeconds)
  row('Records per second', (t) => t.seed.recordsPerSecond)
  row('Data after seeding, MB', (t) => (t.dataKilobytes.seeded ? Math.round(t.dataKilobytes.seeded / 1024) : undefined))
  row('Data at the end, MB', (t) => (t.dataKilobytes.end ? Math.round(t.dataKilobytes.end / 1024) : undefined))
  row('CPU while seeding, avg / max %', (t) => (t.seed.usage ? `${t.seed.usage.cpuAvg} / ${t.seed.usage.cpuMax}` : undefined))
  row('Memory while seeding, max MB', (t) => t.seed.usage?.memMaxMB)
  row('Process memory while seeding, max MB', (t) => t.seed.usage?.anonMaxMB)
  const workloads = [...new Set(r.targets.flatMap((t) => t.workloads.map((w) => w.name)))]
  for (const w of workloads) {
    out.push('', `## ${w}`, '', `| Operation | ${names.map((n) => `${n} per s | ${n} p50 ms | ${n} p99 ms`).join(' | ')} |`, `| --- |${names.map(() => ' ---: | ---: | ---: |').join('')}`)
    const ops = [...new Set(r.targets.flatMap((t) => t.workloads.find((x) => x.name === w)?.ops.map((o) => o.op) ?? []))].sort()
    for (const op of ops) {
      out.push(`| ${op} | ${r.targets.map((t) => {
        const o = t.workloads.find((x) => x.name === w)?.ops.find((x) => x.op === op)
        return o ? `${o.perSecond}${o.errors ? ` (${o.errors} errors)` : ''} | ${o.p50} | ${o.p99}` : ' | | '
      }).join(' | ')} |`)
    }
    out.push(`| CPU avg / max % | ${r.targets.map((t) => {
      const u = t.workloads.find((x) => x.name === w)?.usage
      return u ? `${u.cpuAvg} / ${u.cpuMax} | | ` : ' | | '
    }).join(' | ')} |`)
    out.push(`| Memory max MB | ${r.targets.map((t) => `${t.workloads.find((x) => x.name === w)?.usage?.memMaxMB ?? ''} | | `).join(' | ')} |`)
    out.push(`| Process memory max MB | ${r.targets.map((t) => `${t.workloads.find((x) => x.name === w)?.usage?.anonMaxMB ?? ''} | | `).join(' | ')} |`)
    for (const t of r.targets) {
      const failed = t.workloads.find((x) => x.name === w)?.failed
      if (failed) out.push('', `${t.target}: could not run. ${failed}`)
      const skipped = t.workloads.find((x) => x.name === w)?.skipped
      if (skipped) out.push('', `${t.target}: skipped, ${skipped}`)
      const notes = t.workloads.find((x) => x.name === w)?.notes
      if (notes) out.push('', `${t.target}: ${Object.entries(notes).map(([k, v]) => `${k} ${v}`).join(', ')}`)
    }
  }
  return `${out.join('\n')}\n`
}
