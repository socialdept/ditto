// Reads targets from an Atmosfera sandbox: every PDS in it, reached by its service name on the sandbox's network.

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { TargetsFile } from './targets.ts'

type Manifest = { handleDomain: string; project: string; pds: { name: string; flavor?: string }[] }

export async function atmosTargets(sandbox: string): Promise<TargetsFile & { network: string }> {
  const dir = join(process.env.ATMOSFERA_DATA ?? join(homedir(), '.local/share/atmosfera'), 'sandboxes', sandbox)
  const file = Bun.file(join(dir, 'sandbox.json'))
  if (!(await file.exists())) throw new Error(`No Atmosfera sandbox named "${sandbox}" in ${dir}.`)
  const m = (await file.json()) as Manifest
  const env = await Bun.file(join(dir, '.env')).text().catch(() => '')
  const adminPassword = env.match(/^ADMIN_PASSWORD=(.*)$/m)?.[1]?.trim()

  const targets = m.pds.map((p, i) => ({
    name: p.name,
    url: `http://${p.name}:3000`,
    // The first PDS takes the sandbox's handle domain, the others a subdomain named after them.
    handleDomain: i === 0 ? m.handleDomain : `${p.name}.${m.handleDomain}`,
    adminPassword,
  }))
  const reference = m.pds.find((p) => (p.flavor ?? 'reference') === 'reference')
  if (!reference) throw new Error(`Sandbox "${sandbox}" has no reference PDS to compare against.`)
  return { reference: reference.name, targets, network: `${m.project}_net` }
}
