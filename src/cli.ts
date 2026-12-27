#!/usr/bin/env bun
// ditto runs scenarios against PDSes and judges each one against the AT Protocol spec. It can also compare them with
// one another, call by call.

import { Glob } from 'bun'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { atmosTargets } from './atmos.ts'
import { bench } from './bench/host.ts'
import { benchRun, type BenchOptions } from './bench/run.ts'
import { SIZES } from './bench/plan.ts'
import { WORKLOADS } from './bench/workloads.ts'
import { COMPARABLE, CONTROL_DIR, candidateFile, down, logs, operateOn, targets as ciTargets, up, type Network } from './ci.ts'
import { serveOperator } from './operator.ts'
import { snapshot, type SnapshotFixture } from './snapshot.ts'
import { docker } from './docker.ts'
import { baseline, loadExpectations, scenarioMatches, type Expectation } from './expectations.ts'
import { junit } from './junit.ts'
import { newSeed } from './random.ts'
import { details, line, summary, unused } from './report.ts'
import { failed, run, type ScenarioResult } from './runner.ts'
import type { Scenario, Suite } from './scenario.ts'
import { attachKnownResults, loadTargets, pick, type TargetsFile } from './targets.ts'
import { timings } from './timings.ts'

const root = join(dirname(import.meta.path), '..')
const BUN_IMAGE = 'oven/bun:1.3.14-alpine'
/** Where a run inside the container leaves its results for the host. */
const HANDOFF = 'reports/.handoff.json'

const usage = `Usage: ditto <command> [options]

Commands:
  run              Run scenarios against every target and judge each one against the spec
  ci <candidate>   Start a throwaway network with the candidate, run the scenarios on it, and remove it.
                   The candidate is a built-in name (cocoon) or a compose file. Needs only Docker
  list             List the scenarios and their ids
  bench <candidate>
                   Start a throwaway network with the candidate and a Bluesky PDS, fill each with the same accounts
                   and records, and time the same load on each. Needs only Docker
  snapshot <url> <accounts.json>
                   Print what a PDS holds for the accounts in the file, as JSON, to compare two PDSes or one PDS
                   before and after a change. Needs --admin-password

Options:
  --atmos <sandbox>              Take targets from an Atmosfera sandbox and run on its network
  --targets <file>               Take targets from a JSON file
  --target <name>                Run only this target (repeatable). --candidate is the old name
  --compare <name>               Also compare every other target with this one, call by call. With ci: bluesky
  --fail-on-differences          Fail the run when a target differs from the compared one
  --expectations [name=]<file>   A target's .ditto.yml. The name can be left out when there is one target under test.
  --write-expectations <file>    Add a fail entry for every scenario the target fails, keeping existing entries
  --suite <prefix>               Only suites whose name starts with this, such as server.sessions. Repeatable
  --grep <text>                  Only scenarios whose title contains this
  --kind <happy|sad>             Only happy or only sad paths
  --concurrency <n>              Scenarios run at once (default 4)
  --seed <text>                  The seed for scenarios' random values, printed by every run, to replay one
  --json <file>                  Write the full results, every call included, to this file
  --junit <file>                 Write JUnit XML for CI, one test case per scenario and target
  --timings                      Show response times per method and target
  --verbose                      Show notes, accepted differences and known failures as well

snapshot options:
  --admin-password <password>    The PDS's admin password, or DITTO_ADMIN_PASSWORD

ci options:
  --image <image>                The candidate image to test, such as a fork's build
  --env <key=value>              Sets an environment variable on the candidate, such as a fork's own setting. Repeatable
  --services <names>             Adds run services to the candidate's ditto.services, for a build set up with more. Repeatable
  --logs <file>                  Where a failed run writes every service's log (default reports/<project>.log)
  --keep                         Leave the network running after the run, to look into it

bench options (and --image, --env, --keep, --seed, --concurrency and --json from above):
  --size <name>                  ${Object.values(SIZES).map((z) => `${z.name} (${z.accounts.toLocaleString('en-US')} accounts, ${z.records.toLocaleString('en-US')} records)`).join(', ')}. Default tiny
  --workload <name>              Only this workload: ${WORKLOADS.map((w) => w.name).join(', ')}. Repeatable
  --duration <seconds>           How long each workload runs (default 60)
  --cpus <n>                     CPUs for each PDS (default 4)
  --memory <size>                Memory for each PDS (default 4g)
  --candidate-only               Leave out the Bluesky PDS, to compare against an earlier run with the same seed
  --accounts <n>                 A size of its own: this many accounts, with --records and --whales (a comma list)
  --plan <file>                  Run a paced plan (src/bench/paced.ts) after seeding, in place of the workloads`

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    atmos: { type: 'string' },
    targets: { type: 'string' },
    target: { type: 'string', multiple: true },
    candidate: { type: 'string', multiple: true },
    compare: { type: 'string' },
    'fail-on-differences': { type: 'boolean' },
    expectations: { type: 'string', multiple: true },
    'write-expectations': { type: 'string' },
    suite: { type: 'string', multiple: true },
    grep: { type: 'string' },
    kind: { type: 'string' },
    concurrency: { type: 'string' },
    seed: { type: 'string' },
    json: { type: 'string' },
    junit: { type: 'string' },
    timings: { type: 'boolean' },
    verbose: { type: 'boolean' },
    image: { type: 'string' },
    env: { type: 'string', multiple: true },
    services: { type: 'string', multiple: true },
    logs: { type: 'string' },
    keep: { type: 'boolean' },
    'admin-password': { type: 'string' },
    size: { type: 'string' },
    workload: { type: 'string', multiple: true },
    duration: { type: 'string' },
    cpus: { type: 'string' },
    memory: { type: 'string' },
    'candidate-only': { type: 'boolean' },
    plan: { type: 'string' },
    accounts: { type: 'string' },
    records: { type: 'string' },
    whales: { type: 'string' },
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

const named = () => [...(values.target ?? []), ...(values.candidate ?? [])]
/** The name of the target the run compares with, from --compare or the targets file. */
const comparedName = (targets: TargetsFile) => values.compare ?? targets.compare ?? targets.reference

/** Loads --expectations onto the targets under test, on the host, so the files need not be inside the container. */
async function attachExpectations(targets: TargetsFile) {
  const candidates = targets.targets.filter((t) => t.name !== targets.partner && t.name !== comparedName(targets) && (!named().length || named().includes(t.name)))
  for (const arg of values.expectations ?? []) {
    const eq = arg.indexOf('=')
    const name = eq > 0 ? arg.slice(0, eq) : undefined
    const path = eq > 0 ? arg.slice(eq + 1) : arg
    const target = name ? candidates.find((c) => c.name === name) : candidates.length === 1 ? candidates[0] : undefined
    if (!target) throw new Error(name ? `No target named "${name}".` : 'Name the target, as --expectations <name>=<file>, when there is more than one.')
    target.expectationSet = await loadExpectations(resolve(path))
  }
}

/** Options the host handles itself, which the run inside the container does not get. */
const HOST_VALUES = new Set(['--atmos', '--expectations', '--write-expectations', '--image', '--env', '--services', '--logs'])

const RUN_SERVICES = ['tls', 'relay', 'ozone', 'reports', 'appview', 'dns', 'ratelimits']

/** --services names, added to the candidate's own. */
function addServices(targets: TargetsFile, names: string[]) {
  const extra = names.flatMap((n) => n.split(/[\s,]+/)).filter(Boolean)
  const unknown = extra.filter((n) => !RUN_SERVICES.includes(n))
  if (unknown.length) throw new Error(`--services takes ${RUN_SERVICES.join(', ')}, got ${unknown.join(', ')}.`)
  if (!extra.length) return
  const candidate = targets.targets[0]
  if (candidate) candidate.services = [...new Set([...(candidate.services ?? []), ...extra])]
}

/** --env KEY=VALUE pairs, set on the candidate's container. */
function candidateEnv(pairs: string[]): Record<string, string> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const eq = pair.indexOf('=')
      if (eq < 1) throw new Error(`--env takes KEY=VALUE, got "${pair}".`)
      return [pair.slice(0, eq), pair.slice(eq + 1)]
    }),
  )
}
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
async function inNetwork(network: string, targets: TargetsFile, name?: string, volumes: string[] = []): Promise<number> {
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
    ['docker', 'run', '--rm', '-i', ...(tty ? ['-t'] : []), ...(name ? ['--name', name] : []), '--network', network, '-v', `${root}:/ditto`, ...volumes.flatMap((v) => ['-v', v]), '-w', '/ditto', '-e', 'DITTO_TARGETS', '-e', `NO_COLOR=${tty ? '' : '1'}`, BUN_IMAGE, 'bun', 'src/cli.ts', ...args],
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
  const compared = comparedName(targets)
  const names = [...new Set(results.flatMap((r) => r.targets.map((t) => t.target)))].filter((n) => n !== compared)
  if (names.length !== 1) throw new Error('--write-expectations needs exactly one target under test. Pick one with --target.')
  const target = targets.targets.find((t) => t.name === names[0])
  const failing = results.filter((r) => r.targets.some((t) => t.target === names[0] && t.verdict === 'fail')).map((r) => r.id)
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

  if (command === 'snapshot') return printSnapshot(positionals[1], positionals[2])
  if (command === 'bench') return startBench(positionals[1])
  if (command === 'bench-run') return inBench()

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

  if (targets.reference && !targets.compare) console.log('The targets file names a reference. Since 0.2 it is called compare, and targets are judged against the spec.')
  await attachKnownResults(targets)
  const { targets: judged, compareWith, partner } = pick(targets, { names: named(), compareWith: values.compare })
  if (!judged.length) {
    console.error('There are no targets to run.')
    return 1
  }
  if (!scenarios.length) {
    console.error('No scenarios match.')
    return 1
  }

  console.log(`Targets ${judged.map((t) => `${t.name} (${t.url})`).join(', ')}${compareWith ? `, compared with ${compareWith.name}` : ''}${partner ? `, partner ${partner.name}` : ''}`)
  for (const c of judged) {
    if (c.expectationSet) console.log(`Expectations for ${c.name} from ${c.expectationSet.source}, ${c.expectationSet.expectations.length} entries`)
  }
  const seed = values.seed || newSeed()
  console.log(`Seed ${seed}`)
  console.log('')
  const { results, used } = await run(scenarios, judged, {
    partner,
    compareWith,
    seed,
    concurrency: Number(values.concurrency ?? 4),
    onResult: (r) => console.log(line(r)),
  })
  console.log(details(results, !!values.verbose))

  // An entry did nothing if it names no scenario at all, or names scenarios that ran without needing it.
  const ranIds = scenarios.map((s) => s.id)
  const idle = judged.flatMap((c) =>
    (c.expectationSet?.expectations ?? [])
      .filter((e: Expectation) => !used.has(e))
      .map((e: Expectation) => ({ target: c.name, entry: e, known: all.some((s) => scenarioMatches(e.scenario, s.id)), ran: ranIds.some((id) => scenarioMatches(e.scenario, id)) }))
      .filter((x) => !x.known || x.ran),
  )
  const idleText = unused(idle)
  if (idleText) console.log(idleText)
  console.log(summary(results, compareWith?.name))

  if (values.json) {
    await mkdir(dirname(resolve(values.json)), { recursive: true })
    await Bun.write(values.json, JSON.stringify({ targets: judged.map((t) => t.name), compareWith: compareWith?.name, results }, null, 2))
    if (values.json !== HANDOFF) console.log(`\nResults written to ${shown(resolve(values.json))}`)
  }
  if (values.junit) {
    await mkdir(dirname(resolve(values.junit)), { recursive: true })
    await Bun.write(values.junit, junit(results, judged.map((t) => t.name), !!values['fail-on-differences']))
    console.log(`JUnit written to ${shown(resolve(values.junit))}`)
  }
  if (values.timings) console.log(`\n${timings(results, judged.map((t) => t.name))}`)
  if (values['write-expectations']) await writeBaseline(results, targets)

  // The target compared with decides nothing when other targets are under test. Its own results are still shown.
  const underTest = judged.filter((t) => t !== compareWith || judged.length === 1).map((t) => t.name)
  return failed(results, underTest, !!values['fail-on-differences']) ? 1 : 0
}

async function printSnapshot(url: string | undefined, accounts: string | undefined): Promise<number> {
  const adminPassword = values['admin-password'] ?? process.env.DITTO_ADMIN_PASSWORD
  if (!url || !accounts || !adminPassword) {
    console.error('Usage: ditto snapshot <url> <accounts.json> --admin-password <password>')
    return 1
  }
  const fixture = (await Bun.file(accounts).json()) as SnapshotFixture
  const target = { name: 'snapshot', url: url.replace(/\/+$/, ''), handleDomain: '', adminPassword }
  console.log(JSON.stringify(await snapshot(target, fixture), null, 2))
  return 0
}

function benchOptions(): BenchOptions {
  const size = values.size ?? (values.accounts ? 'custom' : 'tiny')
  const custom = values.accounts ? { accounts: Number(values.accounts), records: Number(values.records ?? Number(values.accounts) * 100), whales: (values.whales ?? '').split(',').filter(Boolean).map(Number) } : undefined
  if (!custom && !SIZES[size]) throw new Error(`--size takes ${Object.keys(SIZES).join(', ')}, got ${size}.`)
  const unknown = (values.workload ?? []).filter((w) => !WORKLOADS.some((x) => x.name === w))
  if (unknown.length) throw new Error(`--workload takes ${WORKLOADS.map((w) => w.name).join(', ')}, got ${unknown.join(', ')}.`)
  return { size, ...(custom ? { custom } : {}), ...(values.plan ? { plan: JSON.parse(readFileSync(values.plan, 'utf8')) } : {}), workloads: values.workload ?? [], seconds: Number(values.duration ?? 60), concurrency: Number(values.concurrency ?? 32), seed: values.seed || newSeed() }
}

async function startBench(arg: string | undefined): Promise<number> {
  if (!arg) {
    console.error('Name the candidate: a built-in name such as cocoon, or a compose file.')
    return 1
  }
  return bench(root, candidateFile(arg), { ...benchOptions(), image: values.image, env: candidateEnv(values.env ?? []), cpus: values.cpus ?? '4', memory: values.memory ?? '4g', keep: !!values.keep, candidateOnly: !!values['candidate-only'], json: values.json && resolve(values.json) })
}

/** The bench inside the network, started by ditto bench with the targets and options in the environment. */
async function inBench(): Promise<number> {
  const targets = (JSON.parse(process.env.DITTO_TARGETS ?? '{}') as TargetsFile).targets ?? []
  const options = JSON.parse(process.env.DITTO_BENCH ?? '{}') as BenchOptions
  const save = (r: unknown) => Bun.write(join(root, 'reports/.bench.json'), JSON.stringify(r)).then(() => {})
  const results = await benchRun(targets, options, console.log, save)
  await save(results)
  return 0
}

async function ci(arg: string | undefined): Promise<number> {
  if (!arg) {
    console.error('Name the candidate: a built-in name such as cocoon, or a compose file.')
    return 1
  }
  const file = candidateFile(arg)
  if (values.compare && !COMPARABLE.includes(values.compare)) {
    console.error(`ditto ci can compare with ${COMPARABLE.join(', ')}. To compare with another PDS, run it yourself and use ditto run --targets.`)
    return 1
  }
  let net: Network | undefined
  let stopOperator: (() => Promise<void>) | undefined
  // One teardown, however many ways the run ends: the run finishing, a signal, or the run container being removed.
  let finishing: Promise<number> | undefined
  const finish = (code: number) => (finishing ??= teardown(code))
  const teardown = async (code: number) => {
    if (!net) return code
    await stopOperator?.()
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
    net = await up(file, values.image, !!values.compare, candidateEnv(values.env ?? []))
    const targets = await ciTargets(net)
    addServices(targets, values.services ?? [])
    await attachExpectations(targets)
    const network = net
    stopOperator = serveOperator(network.controlDir, (req) => operateOn(network, req))
    return await finish(await inNetwork(net.network, targets, `${net.project}-run`, [`${net.clockVolume}:/clock`, `${net.controlDir}:${CONTROL_DIR}`]))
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
