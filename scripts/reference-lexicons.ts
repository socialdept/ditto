// Writes suites/lexicons/reference.json: every record lexicon the reference PDS validates, and every lexicon they refer
// to, as the reference built them. The reference names its lexicons in packages/pds/lexicons.json, with where each one
// comes from and its CID. This reads each from the atproto repo at the reference's tag and checks it hashes to that CID.
//
//   bun scripts/reference-lexicons.ts --ref @atproto/pds@0.7.1
//   bun scripts/reference-lexicons.ts --check
//
// Without --ref it uses the tag already in reference.json. Use the @atproto/pds version of the image ci/compose.yml
// pins. --check compares reference.json with a fresh fetch and exits 1 when they differ.

import { cidForLex } from '@atproto/lex-cbor'
import { jsonToLex } from '@atproto/lexicon'
import { parseArgs } from 'node:util'
import { join } from 'node:path'

type Doc = { id: string; defs: Record<string, unknown>; [k: string]: unknown }
type Resolution = { uri: string; cid: string }

const OUT = join(import.meta.dir, '..', 'suites', 'lexicons', 'reference.json')
const PDS_DIR = 'packages/pds'

const { values } = parseArgs({ options: { ref: { type: 'string' }, check: { type: 'boolean' } } })

async function get(url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url)
    if (res.ok) return res.text()
    if (res.status === 404 || attempt === 2) throw new Error(`GET ${url}: ${res.status}`)
    await Bun.sleep(1000 * (attempt + 1))
  }
}

const repoFile = (ref: string, path: string) => get(`https://raw.githubusercontent.com/bluesky-social/atproto/refs/tags/${ref}/${path}`)

/** Normalizes a path inside the repo, refusing one that leaves it. */
function repoPath(base: string, rel: string): string {
  const parts: string[] = []
  for (const p of `${base}/${rel}`.split('/')) {
    if (p === '..') {
      if (!parts.length) throw new Error(`${rel} is outside the atproto repo`)
      parts.pop()
    } else if (p && p !== '.') parts.push(p)
  }
  return parts.join('/')
}

/**
 * Whether a lexicon hashes to the CID lexicons.json pins. One installed from the network is pinned by its
 * com.atproto.lexicon.schema record's CID, which includes the record's $type, and one read from a file by the hash of
 * the file alone.
 */
async function matches(doc: Doc, cid: string): Promise<boolean> {
  const { $type: _, ...bare } = doc
  for (const v of [bare, { ...bare, $type: 'com.atproto.lexicon.schema' }]) {
    if ((await cidForLex(jsonToLex(v) as never)).toString() === cid) return true
  }
  return false
}

/** Every lexicon a value refers to, by NSID. */
function refsOf(v: unknown, self: string, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) refsOf(x, self, out)
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const add = (r: string) => out.add(r.startsWith('#') ? self : r.split('#')[0]!)
    if (o.type === 'ref' && typeof o.ref === 'string') add(o.ref)
    if (o.type === 'union' && Array.isArray(o.refs)) for (const r of o.refs) add(r as string)
    for (const x of Object.values(o)) refsOf(x, self, out)
  }
  return out
}

async function main() {
  const existing = (await Bun.file(OUT).exists()) ? ((await Bun.file(OUT).json()) as { reference: string }) : undefined
  const ref = values.ref ?? existing?.reference
  if (!ref) throw new Error('Give the reference tag with --ref, such as @atproto/pds@0.7.1.')
  const manifest = JSON.parse(await repoFile(ref, `${PDS_DIR}/lexicons.json`)) as { resolutions: Record<string, Resolution> }
  const res = manifest.resolutions

  const docs = new Map<string, Doc>()
  const load = async (nsid: string) => {
    const r = res[nsid]
    if (!r) throw new Error(`${nsid} is referred to but not in lexicons.json`)
    const path = r.uri.startsWith('at://')
      ? `${PDS_DIR}/lexicons/${nsid.replaceAll('.', '/')}.json` // where lex install wrote it
      : repoPath(PDS_DIR, r.uri.replace(/^file:\/\//, ''))
    const doc = JSON.parse(await repoFile(ref, path)) as Doc
    if (doc.id !== nsid) throw new Error(`${path} holds the lexicon ${doc.id}`)
    if (!(await matches(doc, r.cid))) throw new Error(`${path} does not hash to ${r.cid}, the CID the reference pins`)
    delete doc.$type
    return doc
  }

  // Every lexicon is read once to find the records, then the records' references are followed.
  const all = new Map<string, Doc>()
  const nsids = Object.keys(res).sort()
  for (let i = 0; i < nsids.length; i += 16) {
    const batch = nsids.slice(i, i + 16)
    for (const [n, d] of await Promise.all(batch.map(async (n) => [n, await load(n)] as const))) all.set(n, d)
  }
  const queue = [...all.values()].filter((d) => (d.defs.main as { type?: string } | undefined)?.type === 'record').map((d) => d.id)
  while (queue.length) {
    const nsid = queue.shift()!
    if (docs.has(nsid)) continue
    const doc = all.get(nsid)
    if (!doc) throw new Error(`${nsid} is referred to but not in lexicons.json`)
    docs.set(nsid, doc)
    for (const r of refsOf(doc.defs, nsid)) if (!docs.has(r)) queue.push(r)
  }

  const out = `${JSON.stringify({ reference: ref, lexicons: Object.fromEntries([...docs].sort(([a], [b]) => a.localeCompare(b))) }, null, 2)}\n`
  if (values.check) {
    const have = (await Bun.file(OUT).exists()) ? await Bun.file(OUT).text() : ''
    if (have !== out) {
      console.error(`suites/lexicons/reference.json differs from the lexicons ${ref} builds. Run bun scripts/reference-lexicons.ts to rewrite it.`)
      process.exit(1)
    }
    console.log(`reference.json matches the lexicons ${ref} builds.`)
    return
  }
  await Bun.write(OUT, out)
  const records = [...docs.values()].filter((d) => (d.defs.main as { type?: string } | undefined)?.type === 'record').length
  console.log(`Wrote ${docs.size} lexicons, ${records} of them records, from ${ref}.`)
}

await main()
