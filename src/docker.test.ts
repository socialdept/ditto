import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { untarOne } from './docker.ts'

test('untarOne reads the file docker cp streams out', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ditto-'))
  const text = 'expectations:\n  - scenario: a.b\n    status: skip\n    reason: x\n'
  await writeFile(join(dir, '.ditto.yml'), text)
  const proc = Bun.spawn(['tar', '--format', 'ustar', '-cf', '-', '-C', dir, '.ditto.yml'], { stdout: 'pipe', env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const tar = new Uint8Array(await new Response(proc.stdout).arrayBuffer())
  await rm(dir, { recursive: true })
  expect(untarOne(tar)).toBe(text)
})
