#!/usr/bin/env bun
// ditto runs the same scenarios against the reference PDS and other PDSes, and reports where they differ.

import { Glob } from 'bun'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { atmosTargets } from './atmos.ts'
import { candidateFile, down, logs, targets as ciTargets, up, type Network } from './ci.ts'
import { docker } from './docker.ts'
import { baseline, loadExpectations, scenarioMatches, type Expectation } from './expectations.ts'
import { junit } from './junit.ts'
import { details, line, summary, unused } from './report.ts'
import { run, type ScenarioResult } from './runner.ts'
import type { Scenario, Suite } from './scenario.ts'
import { loadTargets, pick, type TargetsFile } from './targets.ts'
import { timings } from './timings.ts'

const root = join(dirname(import.meta.path), '..')
const BUN_IMAGE = 'oven/bun:1.3.14-alpine'
/** Where a run inside the container leaves its results for the host. */
const HANDOFF = 'reports/.handoff.json'

const usage = `Usage: ditto <command> [options]

Commands:
  run              Run scenarios against the reference and every candidate
  ci <candidate>   Start a throwaway network with the candidate, run the scenarios on it, and remove it.
                   The candidate is a built-in name (cocoon) or a compose file. Needs only Docker
  list             List the scenarios and their ids

Options:
  --atmos <sandbox>              Take targets from an Atmosfera sandbox and run on its network
  --targets <file>               Take targets from a JSON file
  --candidate <name>             Compare only this candidate (repeatable)
  --expectations [name=]<file>   A candidate's .ditto.yml. The name can be left out when there is one candidate.
  --write-expectations <file>    Add a fail entry for every scenario the candidate fails, keeping existing entries
  --suite <prefix>               Only suites whose name starts with this, such as server.sessions. Repeatable
  --grep <text>                  Only scenarios whose title contains this
  --kind <happy|sad>             Only happy or only sad paths
  --concurrency <n>              Scenarios run at once (default 4)
  --json <file>                  Write the full results, every call included, to this file
  --junit <file>                 Write JUnit XML for CI, one test case per scenario and candidate
  --timings                      Show response times per method, reference against each candidate
  --verbose                      Show notes, accepted differences and known failures as well

ci options:
  --image <image>                The candidate image to test, such as a fork's build
  --logs <file>                  Where a failed run writes every service's log (default reports/ci-<project>.log)
  --keep                         Leave the network running after the run, to look into it`

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    atmos: { type: 'string' },
    targets: { type: 'string' },
    candidate: { type: 'string', multiple: true },
    expectations: { type: 'string', multiple: true },
    'write-expectations': { type: 'string' },
    suite: { type: 'string', multiple: true },
    grep: { type: 'string' },
    kind: { type: 'string' },
    concurrency: { type: 'string' },
    json: { type: 'string' },
    junit: { type: 'string' },
    timings: { type: 'boolean' },
    verbose: { type: 'boolean' },
    image: { type: 'string' },
    logs: { type: 'string' },
    keep: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})

async function allScenarios(): Promise<Scenario[]> {
  const files = [...new Glob('suites/**/*.ts').scanSync({ cwd: root })].sort()
  const suites: Suite[] = []
  for (const f of files) suites.push((await import(join(root, f))).default as Suite)
  return suites.flatMap((s) => s.scenarios)
}

function selected(all: Scenario[]) {
  return all
    .filter((s) => !values.suite?.length || values.suite.some((p) => s.suite.startsWith(p)))
    .filter((s) => !values.grep || s.title.toLowerCase().includes(values.grep.toLowerCase()))
    .filter((s) => !values.kind || s.kind === values.kind)
}

/** Loads --expectations onto the candidates, on the host, so the files need not be inside the container. */
async function attachExpectations(targets: TargetsFile) {
  const candidates = targets.targets.filter((t) => t.name !== targets.reference && t.name !== targets.partner && (!values.candidate?.length || values.candidate.includes(t.name)))
  for (const arg of values.expectations ?? []) {
    const eq = arg.indexOf('=')
    const name = eq > 0 ? arg.slice(0, eq) : undefined
    const path = eq > 0 ? arg.slice(eq + 1) : arg
    const target = name ? candidates.find((c) => c.name === name) : candidates.length === 1 ? candidates[0] : undefined
    if (!target) throw new Error(name ? `No candidate named "${name}".` : 'Name the candidate, as --expectations <name>=<file>, when there is more than one.')
    target.expectationSet = await loadExpectations(resolve(path))
  }
}

/** Options the host handles itself, which the run inside the container does not get. */
const HOST_VALUES = new Set(['--atmos', '--expectations', '--write-expectations', '--image', '--logs'])
const HOST_FLAGS = new Set(['--keep'])

/** This command's arguments as a plain `run` inside the container. */
function runArgs(): string[] {
  const all = Bun.argv.slice(2)
  const out: string[] = []
  const skip = new Set(positionals.map((p) => all.indexOf(p)))
  for (let i = 0; i < all.length; i++) {
    const a = all[i]!
    if (skip.has(i) || HOST_FLAGS.has(a) || [...HOST_VALUES].some((d) => a.startsWith(`${d}=`))) continue
    if (HOST_VALUES.has(a)) {
      i++
      continue
    }
    out.push(a)
  }
  return ['run', ...out]
}

/** Runs the scenarios in a container on the network, where the PDSes are reachable by name. */
async function inNetwork(network: string, targets: TargetsFile, name?: string): Promise<number> {
  const args = runArgs()
  if (values['write-expectations']) args.push('--json', HANDOFF)
  // The container sees the repo at /ditto, so output files must be inside it.
  for (const flag of ['--json', '--junit']) {
    const i = args.indexOf(flag)
    if (i < 0 || args[i + 1] === HANDOFF) continue
    const path = resolve(args[i + 1]!)
    if (!path.startsWith(`${root}/`)) throw new Error(`${flag} must name a file inside ${root}, which the run's container sees.`)
    args[i + 1] = relative(root, path)
  }
  const tty = process.stdout.isTTY
  const proc = Bun.spawn(
    ['docker', 'run', '--rm', '-i', ...(tty ? ['-t'] : []), ...(name ? ['--name', name] : []), '--network', network, '-v', `${root}:/ditto`, '-w', '/ditto', '-e', 'DITTO_TARGETS', '-e', `NO_COLOR=${tty ? '' : '1'}`, BUN_IMAGE, 'bun', 'src/cli.ts', ...args],
    { env: { ...process.env, DITTO_TARGETS: JSON.stringify(targets) }, stdio: ['inherit', 'inherit', 'inherit'] },
  )
  const code = await proc.exited
  if (values['write-expectations']) {
    const handoff = join(root, HANDOFF)
    const { results } = (await Bun.file(handoff).json()) as { results: ScenarioResult[] }
    await rm(handoff, { force: true })
    await writeBaseline(results, targets)
  }
  return code
}

/** A path relative to the working directory when it is inside it, absolute otherwise. */
const shown = (path: string) => (relative(process.cwd(), path).startsWith('..') ? path : relative(process.cwd(), path))

async function writeBaseline(results: ScenarioResult[], targets: TargetsFile) {
  const path = resolve(values['write-expectations']!)
  const names = [...new Set(results.flatMap((r) => r.candidates.map((c) => c.target)))]
  if (names.length !== 1) throw new Error('--write-expectations needs exactly one candidate. Pick one with --candidate.')
  const target = targets.targets.find((t) => t.name === names[0])
  const failing = results.filter((r) => r.candidates.some((c) => c.verdict === 'fail' || c.verdict === 'drift')).map((r) => r.id)
    .sort()
  const existing = target?.expectationSet ?? (await Bun.file(path).exists() ? await loadExpectations(path) : undefined)
  await Bun.write(path, baseline(existing, failing, new Date().toISOString().slice(0, 10)))
  console.log(`\nExpectations for ${names[0]} written to ${shown(path)}`)
}

async function main(): Promise<number> {
  const command = positionals[0]
  if (values.help || !command) {
    console.log(usage)
    return command || values.help ? 0 : 1
  }

  const all = await allScenarios()
  const scenarios = selected(all)
  if (command === 'list') {
    for (const s of scenarios) console.log(`${s.kind.padEnd(5)}  ${s.id}`)
    console.log(`\n${scenarios.length} scenarios`)
    return 0
  }
  if (command === 'ci') {
    if (!scenarios.length) {
      console.error('No scenarios match.')
      return 1
    }
    return ci(positionals[1])
  }
  if (command !== 'run') {
    console.error(`Unknown command "${command}".\n\n${usage}`)
    return 1
  }

  let targets: TargetsFile
  if (values.atmos) {
    const { network, ...file } = await atmosTargets(values.atmos)
    await attachExpectations(file)
    return inNetwork(network, file)
  } else if (process.env.DITTO_TARGETS) {
    targets = JSON.parse(process.env.DITTO_TARGETS)
  } else if (values.targets) {
    targets = await loadTargets(values.targets)
    await attachExpectations(targets)
  } else {
    console.error('Name the targets with --atmos <sandbox> or --targets <file>.')
    return 1
  }

  const { reference, partner, candidates } = pick(targets, values.candidate)
  if (!candidates.length) {
    console.error('There are no candidates to compare with the reference.')
    return 1
  }
  if (!scenarios.length) {
    console.error('No scenarios match.')
    return 1
  }

  console.log(`Reference ${reference.name} (${reference.url}), candidates ${candidates.map((c) => `${c.name} (${c.url})`).join(', ')}${partner ? `, partner ${partner.name}` : ''}`)
  for (const c of candidates) {
    if (c.expectationSet) console.log(`Expectations for ${c.name} from ${c.expectationSet.source}, ${c.expectationSet.expectations.length} entries`)
  }
  console.log('')
  const { results, used } = await run(scenarios, reference, candidates, {
    partner,
    concurrency: Number(values.concurrency ?? 4),
    onResult: (r) => console.log(line(r)),
  })
  console.log(details(results, !!values.verbose))

  // An entry did nothing if it names no scenario at all, or names scenarios that ran without needing it.
  const ranIds = scenarios.map((s) => s.id)
  const idle = candidates.flatMap((c) =>
    (c.expectationSet?.expectations ?? [])
      .filter((e: Expectation) => !used.has(e))
      .map((e: Expectation) => ({ target: c.name, entry: e, known: all.some((s) => scenarioMatches(e.scenario, s.id)), ran: ranIds.some((id) => scenarioMatches(e.scenario, id)) }))
      .filter((x) => !x.known || x.ran),
  )
  const idleText = unused(idle)
  if (idleText) console.log(idleText)
  console.log(summary(results))

  if (values.json) {
    await mkdir(dirname(resolve(values.json)), { recursive: true })
    await Bun.write(values.json, JSON.stringify({ reference: reference.name, candidates: candidates.map((c) => c.name), results }, null, 2))
    if (values.json !== HANDOFF) console.log(`\nResults written to ${shown(resolve(values.json))}`)
  }
  if (values.junit) {
    await mkdir(dirname(resolve(values.junit)), { recursive: true })
    await Bun.write(values.junit, junit(results, candidates.map((c) => c.name)))
    console.log(`JUnit written to ${shown(resolve(values.junit))}`)
  }
  if (values.timings) console.log(`\n${timings(results, reference.name, candidates.map((c) => c.name))}`)
  if (values['write-expectations']) await writeBaseline(results, targets)

  const failed = results.some((r) => r.broken || r.candidates.some((c) => c.verdict === 'fail' || c.verdict === 'xpass'))
  return failed ? 1 : 0
}

async function ci(arg: string | undefined): Promise<number> {
  if (!arg) {
    console.error('Name the candidate: a built-in name such as cocoon, or a compose file.')
    return 1
  }
  const file = candidateFile(arg)
  let net: Network | undefined
  // One teardown, however many ways the run ends: the run finishing, a signal, or the run container being removed.
  let finishing: Promise<number> | undefined
  const finish = (code: number) => (finishing ??= teardown(code))
  const teardown = async (code: number) => {
    if (!net) return code
    // The run's own container is on the network too, and the network cannot be removed while it is.
    await docker(['rm', '-f', `${net.project}-run`])
    if (code !== 0) {
      const path = resolve(values.logs ?? join(root, `reports/${net.project}.log`))
      await mkdir(dirname(path), { recursive: true })
      await logs(net, path)
      console.log(`Service logs written to ${shown(path)}`)
    }
    if (values.keep) console.log(`${net.project} is still running. Remove it with: docker compose -p ${net.project} down -v`)
    else await down(net)
    return code
  }
  // A second signal while the network comes down is ignored, so the teardown always finishes.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (finishing) return
      console.log(`\nStopped. Removing ${net?.project ?? 'the network'}.`)
      void finish(130).then((c) => process.exit(c))
    })
  }
  try {
    net = await up(file, values.image)
    const targets = await ciTargets(net)
    await attachExpectations(targets)
    return await finish(await inNetwork(net.network, targets, `${net.project}-run`))
  } catch (err) {
    net ??= (err as { network?: Network }).network
    console.error((err as Error).message)
    return finish(1)
  }
}

try {
  process.exit(await main())
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}
