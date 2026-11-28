// ditto ci: starts a throwaway network from ci/compose.yml and a candidate's compose file, and gives the targets for a
// run on it. Needs only Docker. Each network has its own project name and fresh secrets, keeps no data, and publishes
// no ports, so runs never clash.

import { Secp256k1Keypair } from '@atproto/crypto'
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { docker, fromContainer } from './docker.ts'
import { SIGN_IN } from './oauth.ts'
import type { Target, TargetsFile } from './targets.ts'

const root = join(import.meta.dir, '..')
const BASE = join(root, 'ci/compose.yml')
const WAIT_SECONDS = 300

export type Network = {
  project: string
  network: string
  /** The candidate compose file. */
  file: string
  env: Record<string, string>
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
  const proc = Bun.spawn(['docker', 'compose', '-p', net.project, '-f', BASE, '-f', net.file, ...args], {
    env: { ...process.env, ...net.env },
    stdout: quiet ? 'pipe' : 'inherit',
    stderr: quiet ? 'pipe' : 'inherit',
  })
  const [out, err, code] = await Promise.all([quiet ? new Response(proc.stdout as ReadableStream).text() : '', quiet ? new Response(proc.stderr as ReadableStream).text() : '', proc.exited])
  return { out, err: err.trim(), code }
}

/** Starts the network and waits until every service is healthy. */
export async function up(file: string, image?: string): Promise<Network> {
  const project = `ditto-ci-${secret().slice(0, 8)}`
  const env: Record<string, string> = {
    DITTO_ADMIN_PASSWORD: secret(),
    DITTO_REF_JWT_SECRET: secret(),
    DITTO_PARTNER_JWT_SECRET: secret(),
    DITTO_CANDIDATE_SECRET: secret(),
    DITTO_REF_ROTATION_KEY: await rotationKey(),
    DITTO_PARTNER_ROTATION_KEY: await rotationKey(),
    ...(image ? { DITTO_CANDIDATE_IMAGE: image } : {}),
  }
  const net = { project, network: `${project}_default`, file, env }
  console.log(`Starting ${project}: the reference PDS, a partner, PLC, Mailpit and ${basename(file, '.yml')}`)
  const res = await compose(net, ['up', '-d', '--wait', '--wait-timeout', String(WAIT_SECONDS)])
  if (res.code !== 0) {
    const error = new Error(`The network did not become healthy within ${WAIT_SECONDS} s.\n${res.err}`) as Error & { network: Network }
    error.network = net
    throw error
  }
  return net
}

/** The targets on a running network: ref, the partner, and the candidate as its labels describe it. */
export async function targets(net: Network): Promise<TargetsFile> {
  const labels = await serviceLabels(net, 'candidate')
  const handleDomain = labels['ditto.handle-domain']
  if (!handleDomain) throw new Error(`${net.file} gives the candidate no ditto.handle-domain label.`)
  const name = labels['ditto.name'] || basename(net.file).replace(/\.ya?ml$/, '')
  const common = { adminPassword: net.env.DITTO_ADMIN_PASSWORD, plc: 'http://plc:2582', mail: 'http://mailpit:8025', mailKind: 'mailpit' as const }
  const reference = (service: string): Target => ({ name: service, url: `http://${service}:3000`, handleDomain: `${service}.ditto.test`, publicHost: `${service}.ditto.test`, oauthSignIn: 'atproto-oauth-provider', ...common })
  const signIn = labels['ditto.oauth-sign-in']
  if (signIn && !(signIn in SIGN_IN)) throw new Error(`${net.file} names the OAuth sign-in "${signIn}". Use ${Object.keys(SIGN_IN).join(', ')}.`)
  return {
    reference: 'ref',
    partner: 'partner',
    targets: [
      reference('ref'),
      reference('partner'),
      { name, url: 'http://candidate:3000', handleDomain, publicHost: labels['ditto.public-host'] || 'candidate.ditto.test', oauthSignIn: signIn, ...common, expectationSet: await fromContainer(net.project, 'candidate') },
    ],
  }
}

async function serviceLabels(net: Network, service: string): Promise<Record<string, string>> {
  const ps = await docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${net.project}`, '--filter', `label=com.docker.compose.service=${service}`])
  const id = new TextDecoder().decode(ps.out).trim().split('\n')[0]
  if (!id) throw new Error(`${net.file} has no running service named ${service}.`)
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
  await compose(net, ['down', '-v', '--remove-orphans', '--timeout', '5'])
}
