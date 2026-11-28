// Docker helpers shared by --atmos and ditto ci: running the docker CLI, and reading a candidate's .ditto.yml out of its
// running container.

import { posix } from 'node:path'
import { parseExpectations, type ExpectationSet } from './expectations.ts'

/** The image label that names where a PDS image keeps its .ditto.yml. Without it, ditto looks at /.ditto.yml. */
export const EXPECTATIONS_LABEL = 'ditto.expectations'
const DEFAULT_PATH = '/.ditto.yml'

export async function docker(args: string[]) {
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
  const set = parseExpectations(untarOne(cp.out), `${service} image ${path}`)
  // A sign-in module's path is relative to the .ditto.yml, inside the image.
  if (set.signIn && 'module' in set.signIn) {
    const modulePath = posix.resolve(posix.dirname(path), set.signIn.module)
    const mod = await docker(['cp', `${id}:${modulePath}`, '-'])
    if (mod.code !== 0) throw new Error(`${service} image ${path}: oauth.sign-in names ${modulePath}, but there is no file there.`)
    set.signIn.code = untarOne(mod.out)
  }
  return set
}

/** The first file in a tar stream. */
export function untarOne(tar: Uint8Array): string {
  const size = parseInt(new TextDecoder().decode(tar.subarray(124, 136)).replace(/\0/g, '').trim(), 8)
  if (!Number.isFinite(size)) throw new Error('Could not read the file docker copied out.')
  return new TextDecoder().decode(tar.subarray(512, 512 + size))
}
