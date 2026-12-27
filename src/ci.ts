// ditto ci: starts a throwaway network from ci/compose.yml and a candidate's compose file, and gives the targets for a
// run on it. Needs only Docker. Each network has its own project name and fresh secrets, keeps no data, and publishes
// no ports, so runs never clash.

import { Secp256k1Keypair } from '@atproto/crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { docker, fromContainer } from './docker.ts'
import { IMPLEMENTATIONS, type Implementation, type Target, type TargetsFile } from './targets.ts'
import type { OperatorAnswer, OperatorRequest } from './operator.ts'
import { makeTls } from './tls.ts'

const root = join(import.meta.dir, '..')
const BASE = join(root, 'ci/compose.yml')
const WAIT_SECONDS = 300

export type Network = {
  project: string
  network: string
  /** The volume holding the clock offsets ditto writes, mounted at /clock in the run's container. */
  clockVolume: string
  /** The candidate compose file. */
  file: string
  env: Record<string, string>
  /** Whether the network has a Bluesky PDS to compare with. */
  compare: boolean
  /** A compose file setting --env values on the candidate, when there are any. */
  override?: string
  /** More compose files laid over the network, such as ditto bench's. */
  extra?: string[]
  /** The run's CA and the stubs' certificate (src/tls.ts), mounted into the stubs and, the CA only, into each PDS. */
  tlsDir: string
  /** The folder operator requests go through (src/operator.ts), mounted at /control in the run's container. */
  controlDir: string
}

/** A built-in candidate's name, such as cocoon, or the path of a compose file. */
export function candidateFile(arg: string): string {
  const builtIn = join(root, 'ci/candidates', `${arg}.yml`)
  if (/^[a-z0-9-]+$/.test(arg) && existsSync(builtIn)) return builtIn
  const path = resolve(arg)
  if (!existsSync(path)) throw new Error(`No candidate named "${arg}" and no compose file at ${path}.`)
  return path
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const secret = () => hex(crypto.getRandomValues(new Uint8Array(16)))
const rotationKey = async () => hex(await (await Secp256k1Keypair.create({ exportable: true })).export())

async function compose(net: Network, args: string[], quiet = true) {
  const proc = Bun.spawn(['docker', 'compose', '-p', net.project, '-f', BASE, '-f', net.file, ...(net.override ? ['-f', net.override] : []), ...(net.extra ?? []).flatMap((f) => ['-f', f]), ...(net.compare ? ['--profile', 'compare'] : []), ...args], {
    env: { ...process.env, ...net.env },
    stdout: quiet ? 'pipe' : 'inherit',
    stderr: quiet ? 'pipe' : 'inherit',
  })
  const [out, err, code] = await Promise.all([quiet ? new Response(proc.stdout as ReadableStream).text() : '', quiet ? new Response(proc.stderr as ReadableStream).text() : '', proc.exited])
  return { out, err: err.trim(), code }
}

/**
 * A /24 for the run's network, picked at random from 10.200.0.0 to 10.249.255.0 so runs side by side rarely share one.
 * The stubs take .53, as the network's DNS server, and every other container gets an address from the upper half.
 */
export function subnet(rand = Math.random) {
  const prefix = `10.${200 + Math.floor(rand() * 50)}.${Math.floor(rand() * 256)}`
  return { DITTO_SUBNET: `${prefix}.0/24`, DITTO_IP_RANGE: `${prefix}.128/25`, DITTO_DNS_IP: `${prefix}.53` }
}

/** The run services the network's Bluesky PDSes are set up with, as in ci/compose.yml. */
const BLUESKY_SERVICES = ['tls', 'appview', 'ozone', 'reports', 'dns', 'relay']

/** The implementations `ditto ci` can start to compare with. */
export const COMPARABLE = ['bluesky']

/** Starts the network and waits until every service is healthy. With compare, it adds a Bluesky PDS to compare with. */
export async function up(file: string, image?: string, compare = false, candidateEnv: Record<string, string> = {}, extra: string[] = []): Promise<Network> {
  const project = `ditto-ci-${secret().slice(0, 8)}`
  const tlsDir = await mkdtemp(join(tmpdir(), 'ditto-tls-'))
  const controlDir = await mkdtemp(join(tmpdir(), 'ditto-control-'))
  await makeTls(tlsDir)
  const env: Record<string, string> = {
    ...subnet(),
    DITTO_TLS_DIR: tlsDir,
    // The stubs service runs the repo's own code, mounted like the run's container.
    DITTO_ROOT: resolve(import.meta.dir, '..'),
    DITTO_ADMIN_PASSWORD: secret(),
    DITTO_REF_JWT_SECRET: secret(),
    DITTO_PARTNER_JWT_SECRET: secret(),
    DITTO_CANDIDATE_SECRET: secret(),
    DITTO_RATE_LIMIT_BYPASS_KEY: secret(),
    DITTO_REF_ROTATION_KEY: await rotationKey(),
    DITTO_PARTNER_ROTATION_KEY: await rotationKey(),
    // DITTO_DEFAULT_IMAGE tells a candidate file its own default image runs, for settings only that image needs.
    ...(image ? { DITTO_CANDIDATE_IMAGE: image } : { DITTO_DEFAULT_IMAGE: '1' }),
  }
  const net: Network = { project, network: `${project}_default`, clockVolume: `${project}_clock`, file, env, compare, tlsDir, controlDir, extra }
  if (Object.keys(candidateEnv).length) {
    // JSON strings are YAML strings, so values need no further quoting.
    net.override = join(await mkdtemp(join(tmpdir(), 'ditto-')), 'candidate-env.yml')
    await Bun.write(net.override, `services:\n  candidate:\n    environment:\n${Object.entries(candidateEnv).map(([k, v]) => `      ${JSON.stringify(k)}: ${JSON.stringify(v)}\n`).join('')}`)
  }
  console.log(`Starting ${project}: ${basename(file, '.yml')}, ${compare ? 'a Bluesky PDS to compare with, ' : ''}a partner, PLC and Mailpit`)
  let res = await compose(net, ['up', '-d', '--wait', '--wait-timeout', String(WAIT_SECONDS)])
  // A subnet another network on the host already uses refuses the network, so the run tries a few more.
  for (let tries = 0; res.code !== 0 && /overlap|address already in use/i.test(res.err) && tries < 4; tries++) {
    await compose(net, ['down', '-v', '--remove-orphans', '--timeout', '5'])
    Object.assign(env, subnet())
    res = await compose(net, ['up', '-d', '--wait', '--wait-timeout', String(WAIT_SECONDS)])
  }
  if (res.code !== 0) {
    const error = new Error(`The network did not become healthy within ${WAIT_SECONDS} s.\n${res.err}`) as Error & { network: Network }
    error.network = net
    throw error
  }
  return net
}

/** The targets on a running network: the candidate as its labels describe it, the partner, and bluesky when compared with. */
export async function targets(net: Network): Promise<TargetsFile> {
  const labels = await serviceLabels(net, 'candidate')
  const handleDomain = labels['ditto.handle-domain']
  if (!handleDomain) throw new Error(`${net.file} gives the candidate no ditto.handle-domain label.`)
  const name = labels['ditto.name'] || basename(net.file).replace(/\.ya?ml$/, '')
  const implementation = labels['ditto.implementation'] as Implementation | undefined
  if (implementation && !IMPLEMENTATIONS.includes(implementation)) throw new Error(`${net.file} gives the candidate ditto.implementation "${implementation}". Use ${IMPLEMENTATIONS.join(', ')}.`)
  const common = { adminPassword: net.env.DITTO_ADMIN_PASSWORD, rateLimitBypassKey: net.env.DITTO_RATE_LIMIT_BYPASS_KEY, plc: 'http://plc:2582', mail: 'http://mailpit:8025', mailKind: 'mailpit' as const, stubs: 'http://stubs:8080' }
  const bluesky = (name: string, service: string, clock?: string): Target => ({ name, implementation: 'bluesky', url: `http://${service}:3000`, handleDomain: `${service}.ditto.test`, publicHost: `${service}.ditto.test`, ...common, services: BLUESKY_SERVICES, ...(clock ? { clock } : {}) })
  return {
    ...(net.compare ? { compare: 'bluesky' } : {}),
    partner: 'partner',
    targets: [
      {
        name,
        url: 'http://candidate:3000',
        handleDomain,
        publicHost: labels['ditto.public-host'] || 'candidate.ditto.test',
        ...common,
        ...(implementation ? { implementation } : {}),
        ...(labels['ditto.clock'] ? { clock: labels['ditto.clock'] } : {}),
        ...(labels['ditto.services'] ? { services: labels['ditto.services'].split(/[\s,]+/).filter(Boolean) } : {}),
        operator: { dir: CONTROL_DIR, service: 'candidate', backup: !!labels['ditto.data'] },
        expectationSet: await fromContainer(net.project, 'candidate'),
      },
      ...(net.compare ? [{ ...bluesky('bluesky', 'ref', '/clock/ref'), operator: { dir: CONTROL_DIR, service: 'ref', backup: true } }] : []),
      bluesky('partner', 'partner'),
    ],
  }
}

export async function containerId(net: Network, service: string): Promise<string> {
  // -a, since a stopped container keeps its id and labels.
  const ps = await docker(['ps', '-aq', '--filter', `label=com.docker.compose.project=${net.project}`, '--filter', `label=com.docker.compose.service=${service}`, '--filter', 'label=com.docker.compose.oneoff=False'])
  const id = new TextDecoder().decode(ps.out).trim().split('\n')[0]
  if (!id) throw new Error(`${net.file} has no service named ${service}.`)
  return id
}

async function serviceLabels(net: Network, service: string): Promise<Record<string, string>> {
  const id = await containerId(net, service)
  const inspect = await docker(['inspect', '-f', '{{json .Config.Labels}}', id])
  return (JSON.parse(new TextDecoder().decode(inspect.out) || 'null') as Record<string, string> | null) ?? {}
}

/** Every service's log, for a failed run. */
export async function logs(net: Network, path: string) {
  const res = await compose(net, ['logs', '--no-color', '--timestamps'])
  await Bun.write(path, res.out + res.err)
}

/** Stops the network and removes its containers, volumes and network. */
export async function down(net: Network) {
  // --rmi local removes the images built for this project, such as the Bluesky PDS with libfaketime. The build cache
  // keeps their layers, so the next run builds them again in seconds.
  await compose(net, ['down', '-v', '--rmi', 'local', '--remove-orphans', '--timeout', '5'])
  if (net.override) await rm(dirname(net.override), { recursive: true, force: true })
  await rm(net.tlsDir, { recursive: true, force: true })
  await rm(net.controlDir, { recursive: true, force: true })
}

/** Where the run's container sees the control folder. */
export const CONTROL_DIR = '/control'

/** How long a PDS may take to report healthy after it starts again. */
const START_SECONDS = 300

/**
 * Carries out an operator request on one of the network's PDSes. A restart stops the PDS, giving it 30 s to shut down,
 * and starts it again. A backup:
 *
 * 1. empties the backup folder, the service's volume at /ditto-backup
 * 2. runs the `ditto.backup` command inside the running PDS, when its labels name one
 * 3. stops the PDS
 * 4. without a `ditto.backup` command, copies the data directory, `ditto.data`, to the backup folder
 * 5. empties the data directory
 * 6. runs the `ditto.restore` command, or copies the backup folder back into the data directory
 * 7. starts the PDS, and restarts any service sharing its network
 *
 * Steps 4 to 6 run in a container of the PDS's own image, with its volumes and settings.
 */
export async function operateOn(net: Network, req: OperatorRequest): Promise<OperatorAnswer> {
  const steps: string[] = []
  const step = async (what: string, args: string[]) => {
    const started = Date.now()
    const res = await compose(net, args)
    steps.push(`${what} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
    if (res.code !== 0) throw new Error(`${what}: ${(res.err || res.out).trim().split('\n').slice(-20).join('\n')}`)
  }
  const inImage = (cmd: string) => ['run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', req.service, '-c', cmd]
  const labels = await serviceLabels(net, req.service)
  if (req.action === 'measure') {
    const data = labels['ditto.data']
    if (!data) return { ok: false, error: `The ${req.service} service has no ditto.data label naming its data directory.`, steps }
    const res = await compose(net, ['exec', '-T', req.service, 'du', '-sk', data])
    const kilobytes = Number(res.out.trim().split(/\s+/)[0])
    return Number.isFinite(kilobytes) && res.code === 0 ? { ok: true, steps: [`Measured ${data}`], kilobytes } : { ok: false, error: res.err || res.out, steps }
  }
  if (req.action === 'limits') {
    if (!req.limits) return { ok: false, error: 'A limits request names no limits.', steps }
    const id = await containerId(net, req.service)
    const res = await docker(['update', '--cpus', req.limits.cpus, '--memory', req.limits.memory, '--memory-swap', req.limits.memory, id])
    if (res.code !== 0) return { ok: false, error: new TextDecoder().decode(res.out) + res.err, steps }
    steps.push(`Set ${req.limits.cpus} CPUs and ${req.limits.memory} of memory`)
    const state = new TextDecoder().decode((await docker(['inspect', '-f', '{{.State.Status}} {{.State.OOMKilled}}', id])).out).trim()
    if (!state.startsWith('running')) {
      steps.push(`The PDS was ${state}, starting it again`)
      await compose(net, ['start', req.service])
      await waitHealthy(net, req.service)
    }
    return { ok: true, steps }
  }
  try {
    if (req.action === 'restart') {
      await step('Stopped the PDS', ['stop', '-t', '30', req.service])
    } else {
      const data = labels['ditto.data']
      if (!data) throw new Error(`The ${req.service} service has no ditto.data label naming its data directory.`)
      await step('Emptied the backup folder', ['exec', '-T', req.service, 'sh', '-c', 'find /ditto-backup -mindepth 1 -delete'])
      if (labels['ditto.backup']) await step(`Backed up with ${labels['ditto.backup']}`, ['exec', '-T', req.service, 'sh', '-c', labels['ditto.backup']])
      await step('Stopped the PDS', ['stop', '-t', '30', req.service])
      if (!labels['ditto.backup']) await step(`Copied ${data} to the backup folder`, inImage(`cp -a ${data}/. /ditto-backup/`))
      await step(`Emptied ${data}`, inImage(`find ${data} -mindepth 1 -delete`))
      const restore = labels['ditto.restore']
      await step(restore ? `Restored with ${restore}` : `Copied the backup folder to ${data}`, inImage(restore ?? `cp -a /ditto-backup/. ${data}/`))
    }
    await step('Started the PDS', ['start', req.service])
    // A service sharing the PDS's network, such as a mail relay on its localhost, stays in the network the stopped
    // container had, so it is restarted to join the new one.
    for (const sidecar of await sharingNetwork(net, req.service)) await step(`Restarted ${sidecar}`, ['restart', sidecar])
    await waitHealthy(net, req.service)
    steps.push('The PDS reported healthy')
    return { ok: true, steps }
  } catch (err) {
    return { ok: false, error: (err as Error).message, steps }
  }
}

/** The services whose network_mode is `service:<service>`, which lose their network when that service stops. */
async function sharingNetwork(net: Network, service: string): Promise<string[]> {
  const res = await compose(net, ['config', '--format', 'json'])
  if (res.code !== 0) throw new Error(`Reading the compose config: ${res.err}`)
  const services = (JSON.parse(res.out) as { services: Record<string, { network_mode?: string }> }).services
  return Object.entries(services)
    .filter(([, s]) => s.network_mode === `service:${service}`)
    .map(([name]) => name)
}

/** Waits for a service's health check to pass after it starts. */
async function waitHealthy(net: Network, service: string) {
  const id = await containerId(net, service)
  const deadline = Date.now() + START_SECONDS * 1000
  for (;;) {
    const res = await docker(['inspect', '-f', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', id])
    const [state, health] = new TextDecoder().decode(res.out).trim().split(' ')
    if (health === 'healthy' || (state === 'running' && !health)) return
    if (state === 'exited' || state === 'dead') {
      const log = await docker(['logs', '--tail', '30', id])
      throw new Error(`The ${service} service stopped while starting:\n${new TextDecoder().decode(log.out)}${log.err}`)
    }
    if (Date.now() > deadline) throw new Error(`The ${service} service did not report healthy within ${START_SECONDS} s.`)
    await Bun.sleep(500)
  }
}
