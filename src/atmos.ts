// Reads targets from an Atmosfera sandbox: every PDS in it, reached by its service name on the sandbox's network.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseExpectations, type ExpectationSet } from './expectations.ts'
import type { Target, TargetsFile } from './targets.ts'

type Manifest = { domain: string; handleDomain: string; project: string; pds: { name: string; flavor?: string; email?: boolean }[] }

/** The image label that names where a PDS image keeps its .ditto.yml. Without it, ditto looks at /.ditto.yml. */
export const EXPECTATIONS_LABEL = 'ditto.expectations'
const DEFAULT_PATH = '/.ditto.yml'

export async function atmosTargets(sandbox: string): Promise<TargetsFile & { network: string }> {
  const dir = join(process.env.ATMOSFERA_DATA ?? join(homedir(), '.local/share/atmosfera'), 'sandboxes', sandbox)
  const file = Bun.file(join(dir, 'sandbox.json'))
  if (!(await file.exists())) throw new Error(`No Atmosfera sandbox named "${sandbox}" in ${dir}.`)
  const m = (await file.json()) as Manifest
  const env = await Bun.file(join(dir, '.env')).text().catch(() => '')
  const adminPassword = env.match(/^ADMIN_PASSWORD=(.*)$/m)?.[1]?.trim()

  // The sandbox runs a mail service when a mail catcher is configured. It serves the codes PDSes email.
  const compose = (await Bun.file(join(dir, 'generated/compose.json')).json().catch(() => ({}))) as { services?: Record<string, unknown> }
  const mail = compose.services?.mail ? 'http://mail:8080' : undefined

  // The first reference PDS is the reference, a second one the partner for scenarios that need two PDSes.
  const [reference, partner] = m.pds.filter((p) => (p.flavor ?? 'reference') === 'reference')
  if (!reference) throw new Error(`Sandbox "${sandbox}" has no reference PDS to compare against.`)

  const targets: Target[] = []
  for (const [i, p] of m.pds.entries()) {
    targets.push({
      name: p.name,
      url: `http://${p.name}:3000`,
      publicHost: `${p.name}.${m.domain}`,
      // The first PDS takes the sandbox's handle domain, the others a subdomain named after them.
      handleDomain: i === 0 ? m.handleDomain : `${p.name}.${m.handleDomain}`,
      adminPassword,
      plc: 'http://plc:2582',
      mail: p.email === false ? undefined : mail,
      expectationSet: p.name === reference.name || p.name === partner?.name ? undefined : await fromContainer(m.project, p.name),
    })
  }
  return { reference: reference.name, partner: partner?.name, targets, network: `${m.project}_net` }
}

async function docker(args: string[]) {
  const proc = Bun.spawn(['docker', ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited])
  return { out: new Uint8Array(out), err: err.trim(), code }
}

/**
 * Reads the .ditto.yml a PDS's image carries, so the expectations always match the build being tested. A fork puts
 * it there in its Dockerfile, at /.ditto.yml or wherever the ditto.expectations label says.
 */
export async function fromContainer(project: string, service: string): Promise<ExpectationSet | undefined> {
  const ps = await docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${service}`])
  const id = new TextDecoder().decode(ps.out).trim().split('\n')[0]
  if (!id) return undefined

  const inspect = await docker(['inspect', '-f', '{{json .Config.Labels}}', id])
  const labels = JSON.parse(new TextDecoder().decode(inspect.out) || 'null') as Record<string, string> | null
  const labelled = labels?.[EXPECTATIONS_LABEL]
  const path = labelled || DEFAULT_PATH

  // docker cp to stdout gives a tar stream and needs no shell in the image.
  const cp = await docker(['cp', `${id}:${path}`, '-'])
  if (cp.code !== 0) {
    if (labelled) throw new Error(`${service}'s image labels ${EXPECTATIONS_LABEL}=${path}, but there is no file there.`)
    return undefined
  }
  return parseExpectations(untarOne(cp.out), `${service} image ${path}`)
}

/** The first file in a tar stream. */
export function untarOne(tar: Uint8Array): string {
  const size = parseInt(new TextDecoder().decode(tar.subarray(124, 136)).replace(/\0/g, '').trim(), 8)
  if (!Number.isFinite(size)) throw new Error('Could not read the file docker copied out.')
  return new TextDecoder().decode(tar.subarray(512, 512 + size))
}
