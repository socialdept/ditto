// Reads targets from an Atmosfera sandbox: every PDS in it, reached by its service name on the sandbox's network.

import { SIGN_IN } from './oauth.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fromContainer } from './docker.ts'
import type { Target, TargetsFile } from './targets.ts'

type Manifest = { domain: string; handleDomain: string; project: string; pds: { name: string; flavor?: string; email?: boolean }[] }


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
      mailKind: 'atmosfera',
      oauthSignIn: signIn(p.flavor ?? 'reference'),
      expectationSet: p.name === reference.name || p.name === partner?.name ? undefined : await fromContainer(m.project, p.name),
    })
  }
  return { reference: reference.name, partner: partner?.name, targets, network: `${m.project}_net` }
}

/** The OAuth sign-in driver for an Atmosfera PDS flavor, when ditto has one. */
const signIn = (flavor: string) => (flavor === 'reference' ? 'atproto-oauth-provider' : flavor in SIGN_IN ? flavor : undefined)
