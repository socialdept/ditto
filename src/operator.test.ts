import { expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { operate, serveOperator, type OperatorRequest } from './operator.ts'

test('a request reaches the handler and its answer comes back, and both files are removed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ditto-operator-'))
  const seen: OperatorRequest[] = []
  const stop = serveOperator(dir, async (req) => {
    seen.push(req)
    return req.action === 'backup' ? { ok: false, error: 'no data directory', steps: ['Stopped the PDS'] } : { ok: true, steps: [] }
  })
  const health = Bun.serve({ port: 0, fetch: () => new Response('{}') })
  try {
    expect(await operate({ dir, service: 'candidate', backup: true }, `http://127.0.0.1:${health.port}`, 'restart')).toEqual({ ok: true, steps: [] })
    expect(await operate({ dir, service: 'candidate', backup: true }, 'http://127.0.0.1:1', 'backup')).toEqual({ ok: false, error: 'no data directory', steps: ['Stopped the PDS'] })
    expect(seen.map((r) => `${r.service} ${r.action}`)).toEqual(['candidate restart', 'candidate backup'])
    expect(await readdir(dir)).toEqual([])
  } finally {
    health.stop()
    await stop()
    await rm(dir, { recursive: true, force: true })
  }
})
