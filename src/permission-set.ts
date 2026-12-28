// Publishing lexicons for OAuth scenarios: permission sets for include: scopes, and space type declarations for bare
// space: grants. Each namespace gets a stub of its own. The schema records sit in the stub's repo, signed with its DID's
// key, and the run's DNS server answers `_lexicon.<authority>` with that DID, the way Lexicon resolution finds a schema.

import { random } from './oauth.ts'
import type { Context } from './scenario.ts'

const SCHEMA = 'com.atproto.lexicon.schema'

export type Permission = Record<string, unknown>

/** A namespace no other scenario uses, such as com.example.ditto.pabcdefgh, and the domain its authority is at. */
export function namespace() {
  const label = `p${random(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 9)
  return { group: `com.example.ditto.${label}`, authority: `${label}.ditto.example.com` }
}

export const repo = (...collection: string[]): Permission => ({ type: 'permission', resource: 'repo', collection })
export const rpc = (lxm: string[], extra: Permission = {}): Permission => ({ type: 'permission', resource: 'rpc', lxm, ...extra })
export const space = (spaceType: string, extra: Permission = {}): Permission => ({ type: 'permission', resource: 'space', spaceType, ...extra })
export const blob = (...accept: string[]): Permission => ({ type: 'permission', resource: 'blob', accept })

/**
 * Publishes a permission set `<group>.authSet` with these permissions: a schema record in a stub's repo, and a
 * `_lexicon` TXT record naming the stub's DID. Without `dns`, the TXT record is left out. `spaces` publishes space type
 * declarations in the same namespace, by name under the group, each with the collections it declares.
 */
export async function publish(
  t: Context,
  permissions: (group: string) => Permission[],
  opts: { dns?: boolean; spaces?: (group: string) => Record<string, string[]>; name?: string } = {},
) {
  const { group, authority } = namespace()
  const nsid = `${group}.${opts.name ?? 'authSet'}`
  const host = await t.stub({ atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: '{url}' } })
  await host.putRecord(SCHEMA, nsid, {
    $type: SCHEMA,
    lexicon: 1,
    id: nsid,
    defs: { main: { type: 'permission-set', title: 'ditto test set', detail: 'Permissions for a ditto scenario.', permissions: permissions(group) } },
  })
  for (const [id, collections] of Object.entries(opts.spaces?.(group) ?? {})) {
    await host.putRecord(SCHEMA, id, { $type: SCHEMA, lexicon: 1, id, defs: { main: { type: 'space', key: 'any', collections } } })
  }
  if (opts.dns !== false) await t.txt(`_lexicon.${authority}`, [`did=${host.did}`])
  return { group, nsid, host }
}
