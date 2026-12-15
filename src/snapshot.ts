// What a PDS holds for some accounts, read back through its API: each account's status, sign-in with its password and
// app password, preferences, repo blocks, records and blobs, and the PDS's takedowns and invite codes. Two snapshots of
// the same data are equal, whether taken from one PDS before and after a restart, or from two PDSes holding the same
// data, so they show what a restart, a restore or a move between implementations lost or changed.

import { createHash } from 'node:crypto'
import type { Target } from './targets.ts'
import { Xrpc, type Auth } from './xrpc.ts'

/** The accounts a snapshot reads, with the passwords to sign in as them. */
export type SnapshotFixture = {
  accounts: { did: string; handle: string; password: string; appPassword?: string }[]
  /** Records an admin took down, by at:// URI. */
  takenDown?: string[]
}

export type Snapshot = { accounts: Record<string, unknown>[]; takedowns: Record<string, unknown>; inviteCodes: unknown }

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/**
 * A CAR file's blocks, as a count and a hash of its sorted CIDs and bytes. Two PDSes may write a repo's blocks in a
 * different order, so the file's own bytes are not compared.
 */
export function carBlocks(car: Uint8Array): string {
  let pos = 0
  const varint = () => {
    let n = 0
    let shift = 0
    for (;;) {
      const b = car[pos++]!
      n += (b & 0x7f) * 2 ** shift
      if (b < 0x80) return n
      shift += 7
    }
  }
  const header = varint()
  pos += header
  const blocks: string[] = []
  while (pos < car.length) {
    const end = varint() + pos
    const start = pos
    varint() // CID version
    varint() // codec
    varint() // multihash code
    const digest = varint()
    pos += digest
    blocks.push(`${Buffer.from(car.subarray(start, pos)).toString('hex')} ${sha(car.subarray(pos, end))}`)
    pos = end
  }
  return `${blocks.length} blocks ${sha(new TextEncoder().encode(blocks.sort().join('\n')))}`
}

/** Reads a snapshot of the fixture's accounts. Needs the target's admin password. */
export async function snapshot(target: Target, fixture: SnapshotFixture): Promise<Snapshot> {
  const x = new Xrpc(target)
  if (!target.adminPassword) throw new Error(`${target.name} has no admin password, which a snapshot needs.`)
  const admin: Auth = { basic: ['admin', target.adminPassword] }
  const outcome = (r: { status: number; error?: string }) => (r.status === 200 ? 'ok' : `${r.status} ${r.error ?? ''}`.trim())
  const bearer = (jwt?: string): Auth | undefined => (jwt ? { bearer: jwt } : undefined)

  const accounts: Record<string, unknown>[] = []
  for (const acct of fixture.accounts) {
    const did = acct.did
    const a: Record<string, unknown> = { did }

    const info = await x.query('com.atproto.admin.getAccountInfo', { auth: admin, query: { did } })
    a.info = {
      outcome: outcome(info),
      handle: info.body?.handle,
      email: info.body?.email,
      emailConfirmed: Boolean(info.body?.emailConfirmedAt),
      invitesDisabled: info.body?.invitesDisabled ?? false,
      deactivated: Boolean(info.body?.deactivatedAt),
    }
    const status = await x.query('com.atproto.sync.getRepoStatus', { query: { did } })
    a.repoStatus = { outcome: outcome(status), active: status.body?.active, status: status.body?.status ?? null, rev: status.body?.rev ?? null }
    const commit = await x.query('com.atproto.sync.getLatestCommit', { query: { did } })
    a.latestCommit = { outcome: outcome(commit), cid: commit.body?.cid ?? null, rev: commit.body?.rev ?? null }

    const session = await x.procedure('com.atproto.server.createSession', { body: { identifier: acct.handle, password: acct.password } })
    a.passwordSignIn = { outcome: outcome(session), active: session.body?.active ?? null, status: session.body?.status ?? null, emailAuthFactor: session.body?.emailAuthFactor ?? null }
    a.wrongPassword = outcome(await x.procedure('com.atproto.server.createSession', { body: { identifier: acct.handle, password: `${acct.password}x` } }))
    const appSession = acct.appPassword ? await x.procedure('com.atproto.server.createSession', { body: { identifier: acct.handle, password: acct.appPassword } }) : undefined
    if (appSession) a.appPasswordSignIn = outcome(appSession)

    const token = bearer(session.body?.accessJwt)
    if (token) {
      const prefs = await x.query('app.bsky.actor.getPreferences', { auth: token })
      a.preferences = prefs.status === 200 ? prefs.body.preferences : outcome(prefs)
      const apps = await x.query('com.atproto.server.listAppPasswords', { auth: token })
      a.appPasswords = apps.status === 200 ? apps.body.passwords.map((p: { name: string; privileged?: boolean }) => ({ name: p.name, privileged: p.privileged ?? false })) : outcome(apps)
    }
    const appToken = bearer(appSession?.body?.accessJwt)
    if (appToken) a.appPasswordPreferences = outcome(await x.query('app.bsky.actor.getPreferences', { auth: appToken }))

    const repo = await x.query('com.atproto.sync.getRepo', { query: { did } })
    a.repoBlocks = repo.status === 200 && repo.bytes ? carBlocks(repo.bytes) : outcome(repo)

    const desc = await x.query('com.atproto.repo.describeRepo', { query: { repo: did } })
    const collections: string[] = desc.body?.collections ?? []
    a.collections = desc.status === 200 ? collections : outcome(desc)
    const records: Record<string, unknown> = {}
    for (const collection of collections) {
      const list = await x.query('com.atproto.repo.listRecords', { query: { repo: did, collection, limit: 100 } })
      records[collection] = list.status === 200 ? list.body.records.map((r: { uri: string; cid: string }) => `${r.uri.split('/').pop()} ${r.cid}`).sort() : outcome(list)
    }
    a.records = records

    const blobs = await x.query('com.atproto.sync.listBlobs', { query: { did } })
    if (blobs.status === 200) {
      const hashes: Record<string, string> = {}
      for (const cid of blobs.body.cids as string[]) {
        const blob = await x.query('com.atproto.sync.getBlob', { query: { did, cid } })
        hashes[cid] = blob.status === 200 && blob.bytes ? sha(blob.bytes) : outcome(blob)
      }
      a.blobs = hashes
    } else a.blobs = outcome(blobs)
    accounts.push(a)
  }

  const takedowns: Record<string, unknown> = {}
  for (const uri of fixture.takenDown ?? []) {
    const res = await x.query('com.atproto.admin.getSubjectStatus', { auth: admin, query: { uri } })
    takedowns[uri] = { outcome: outcome(res), applied: res.body?.takedown?.applied ?? null, ref: res.body?.takedown?.ref ?? null }
  }

  // Only the codes made for the fixture's accounts, since the PDS may hold others.
  const dids = new Set(fixture.accounts.map((a) => a.did))
  const codes = await x.query('com.atproto.admin.getInviteCodes', { auth: admin, query: { limit: 500 } })
  const inviteCodes =
    codes.status === 200
      ? (codes.body.codes as { code: string; available: number; disabled: boolean; forAccount: string; createdBy: string; uses: { usedBy: string }[] }[])
          .filter((c) => dids.has(c.forAccount))
          .map((c) => ({ code: c.code, available: c.available, disabled: c.disabled, forAccount: c.forAccount, createdBy: c.createdBy, uses: c.uses.map((u) => u.usedBy).sort() }))
          .sort((a, b) => a.code.localeCompare(b.code))
      : outcome(codes)

  return { accounts, takedowns, inviteCodes }
}

/** The paths where two snapshots, or any two JSON values, differ, with both values. Empty when they are equal. */
export function differences(before: unknown, after: unknown, path = ''): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
  if (isObject(before) && isObject(after) && Array.isArray(before) === Array.isArray(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    return keys.flatMap((k) => differences(before[k], after[k], path ? `${path}.${k}` : k))
  }
  return [`${path || '(root)'}: ${JSON.stringify(before)} became ${JSON.stringify(after)}`]
}
