// Operator actions on a PDS: restarting it, backing it up and restoring it, and measuring its data directory. The run's container has no Docker, so
// it asks `ditto ci`, which started the network, through a folder both can see. The run writes a request file there,
// ditto ci carries it out with docker compose and writes the answer beside it (src/ci.ts).

import { readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

export type OperatorAction = 'restart' | 'backup' | 'measure' | 'limits'

/** How ditto ci reaches a PDS for operator actions. */
export type Operator = {
  /** The folder requests and answers go through, as the run sees it. */
  dir: string
  /** The PDS's compose service. */
  service: string
  /** Whether the PDS can be backed up and restored: its data directory is known, or it names its own commands. */
  backup: boolean
}

export type OperatorRequest = { id: string; service: string; action: OperatorAction; /** For limits, the CPUs and memory to set. */ limits?: { cpus: string; memory: string } }
export type OperatorAnswer = { ok: boolean; error?: string; steps: string[]; /** For measure, the size of the data directory. */ kilobytes?: number }

/** How long an action may take, the PDS starting again included. */
export const OPERATOR_TIMEOUT_MS = 600_000

/** Asks ditto ci to carry out an action and waits for its answer, then for the PDS to answer its health check. */
export async function operate(op: Operator, url: string, action: OperatorAction, limits?: { cpus: string; memory: string }): Promise<OperatorAnswer> {
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
  const request: OperatorRequest = { id, service: op.service, action, ...(limits ? { limits } : {}) }
  // Written under another name first, so ditto ci never reads half a file.
  await Bun.write(join(op.dir, `${id}.tmp`), JSON.stringify(request))
  await rename(join(op.dir, `${id}.tmp`), join(op.dir, `${id}.request.json`))
  const answerName = `${id}.answer.json`
  const answerFile = Bun.file(join(op.dir, answerName))
  const deadline = Date.now() + OPERATOR_TIMEOUT_MS
  // The folder is listed, not the file checked: Docker Desktop's file sharing can keep answering that a file the
  // container already looked for is missing, after the host has written it.
  while (!(await readdir(op.dir).catch(() => [] as string[])).includes(answerName)) {
    if (Date.now() > deadline) throw new Error(`ditto ci did not finish the ${action} of ${op.service} within ${OPERATOR_TIMEOUT_MS / 1000} s.`)
    await Bun.sleep(250)
  }
  const answer = (await answerFile.json()) as OperatorAnswer
  await rm(answerFile.name!, { force: true })
  if (answer.ok) await waitForHealth(url)
  return answer
}

/** Waits until the PDS answers /xrpc/_health with 200, as it does once it is ready. */
export async function waitForHealth(url: string, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const ok = await fetch(`${url}/xrpc/_health`)
      .then((r) => r.ok)
      .catch(() => false)
    if (ok) return
    if (Date.now() > deadline) throw new Error(`${url} did not answer its health check within ${timeoutMs / 1000} s.`)
    await Bun.sleep(250)
  }
}

/**
 * Carries out every request that arrives in `dir` with `handle`, one at a time, until the returned function is called.
 * ditto ci runs this beside the run's container.
 */
export function serveOperator(dir: string, handle: (req: OperatorRequest) => Promise<OperatorAnswer>): () => Promise<void> {
  let stopped = false
  const loop = (async () => {
    while (!stopped) {
      const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.request.json')).sort()
      for (const name of names) {
        const path = join(dir, name)
        const req = (await Bun.file(path).json()) as OperatorRequest
        await rm(path, { force: true })
        const answer = await handle(req).catch((err: Error): OperatorAnswer => ({ ok: false, error: err.message, steps: [] }))
        await Bun.write(join(dir, `${req.id}.tmp`), JSON.stringify(answer))
        await rename(join(dir, `${req.id}.tmp`), join(dir, `${req.id}.answer.json`))
      }
      await Bun.sleep(200)
    }
  })()
  return async () => {
    stopped = true
    await loop
  }
}
