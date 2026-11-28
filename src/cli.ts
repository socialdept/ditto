#!/usr/bin/env bun
// ditto runs the same scenarios against the reference PDS and other PDSes, and reports where they differ.

import { Glob } from 'bun'
import { mkdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { atmosTargets } from './atmos.ts'
import { details, line, summary } from './report.ts'
import { run } from './runner.ts'
import type { Scenario, Suite } from './scenario.ts'
import { loadTargets, pick, type TargetsFile } from './targets.ts'

const root = join(dirname(import.meta.path), '..')
const BUN_IMAGE = 'oven/bun:1.3.14-alpine'

const usage = `Usage: ditto <command> [options]

Commands:
  run     Run scenarios against the reference and every candidate
  list    List the scenarios

Options:
  --atmos <sandbox>     Take targets from an Atmosfera sandbox and run on its network
  --targets <file>      Take targets from a JSON file
  --candidate <name>    Compare only this candidate (repeatable)
  --suite <prefix>      Only suites whose name starts with this, such as server.sessions
  --grep <text>         Only scenarios whose title contains this
  --kind <happy|sad>    Only happy or only sad paths
  --concurrency <n>     Scenarios run at once (default 4)
  --json <file>         Write the full results, every call included, to this file
  --verbose             Show notes as well as drift and failures`

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    atmos: { type: 'string' },
    targets: { type: 'string' },
    candidate: { type: 'string', multiple: true },
    suite: { type: 'string' },
    grep: { type: 'string' },
    kind: { type: 'string' },
    concurrency: { type: 'string' },
    json: { type: 'string' },
    verbose: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})

async function loadScenarios(): Promise<Scenario[]> {
  const files = [...new Glob('suites/**/*.ts').scanSync({ cwd: root })].sort()
  const suites: Suite[] = []
  for (const f of files) suites.push((await import(join(root, f))).default as Suite)
  return suites
    .flatMap((s) => s.scenarios)
    .filter((s) => !values.suite || s.suite.startsWith(values.suite))
    .filter((s) => !values.grep || s.title.toLowerCase().includes(values.grep.toLowerCase()))
    .filter((s) => !values.kind || s.kind === values.kind)
}

/** Runs this same command again in a container on the sandbox's network, where the PDSes are reachable by name. */
async function inNetwork(network: string, targets: TargetsFile): Promise<number> {
  const args = Bun.argv.slice(2).filter((a, i, all) => a !== '--atmos' && all[i - 1] !== '--atmos')
  const proc = Bun.spawn(
    ['docker', 'run', '--rm', '-i', '--network', network, '-v', `${root}:/ditto`, '-w', '/ditto', '-e', 'DITTO_TARGETS', '-e', `NO_COLOR=${process.stdout.isTTY ? '' : '1'}`, ...(process.stdout.isTTY ? ['-t'] : []), BUN_IMAGE, 'bun', 'src/cli.ts', ...args],
    { env: { ...process.env, DITTO_TARGETS: JSON.stringify(targets) }, stdio: ['inherit', 'inherit', 'inherit'] },
  )
  return await proc.exited
}

async function main(): Promise<number> {
  const command = positionals[0]
  if (values.help || !command) {
    console.log(usage)
    return command || values.help ? 0 : 1
  }

  const scenarios = await loadScenarios()
  if (command === 'list') {
    for (const s of scenarios) console.log(`${s.suite}  ${s.kind.padEnd(5)}  ${s.title}`)
    console.log(`\n${scenarios.length} scenarios`)
    return 0
  }
  if (command !== 'run') {
    console.error(`Unknown command "${command}".\n\n${usage}`)
    return 1
  }

  let targets: TargetsFile
  if (values.atmos) {
    const { network, ...file } = await atmosTargets(values.atmos)
    return inNetwork(network, file)
  } else if (process.env.DITTO_TARGETS) {
    targets = JSON.parse(process.env.DITTO_TARGETS)
  } else if (values.targets) {
    targets = await loadTargets(values.targets)
  } else {
    console.error('Name the targets with --atmos <sandbox> or --targets <file>.')
    return 1
  }

  const { reference, candidates } = pick(targets, values.candidate)
  if (!candidates.length) {
    console.error('There are no candidates to compare with the reference.')
    return 1
  }
  if (!scenarios.length) {
    console.error('No scenarios match.')
    return 1
  }

  console.log(`Reference ${reference.name} (${reference.url}), candidates ${candidates.map((c) => `${c.name} (${c.url})`).join(', ')}\n`)
  const results = await run(scenarios, reference, candidates, {
    concurrency: Number(values.concurrency ?? 4),
    onResult: (r) => console.log(line(r)),
  })
  console.log(details(results, !!values.verbose))
  console.log(summary(results))

  if (values.json) {
    await mkdir(dirname(values.json), { recursive: true })
    await Bun.write(values.json, JSON.stringify({ reference: reference.name, candidates: candidates.map((c) => c.name), results }, null, 2))
    console.log(`\nResults written to ${relative(process.cwd(), values.json) || values.json}`)
  }
  const failed = results.some((r) => r.broken || r.candidates.some((c) => c.verdict === 'fail'))
  return failed ? 1 : 0
}

process.exit(await main())
