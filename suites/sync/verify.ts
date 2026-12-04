// The firehose read the way a relay following sync 1.1 reads it (src/verify-firehose.ts). Each scenario opens a
// subscription before it makes its account, so the verifier follows the account's chain from its first commit, and
// every #commit and #sync it sends is checked: CAR, signature, rev, since, prevData and the inversion of its ops. The
// relay stand-in records the requestCrawl a PDS sends its crawlers.

import { decode } from '@atproto/lex-cbor'
import { readCar, type Commit } from '@atproto/repo'
import { framesFor, type Frame, type Subscription } from '../../src/firehose.ts'
import { happy, suite, type Context, type Session } from '../../src/scenario.ts'
import { FirehoseVerifier } from '../../src/verify-firehose.ts'

const NOTE = 'com.example.ditto.note'
const plc = { needs: ['plc' as const] }
const note = (body: string) => ({ $type: NOTE, body })

/**
 * An account made with a subscription open, so the stream holds its whole history. A new account's chain starts with
 * a #commit or a #sync holding its first commit, either of which the verifier chains from. The reference sends both.
 */
async function followed(t: Context, name: string) {
  const sub = await t.subscribe()
  const s = await t.createAccount(name)
  await sub.waitFor((fs) => framesFor(fs, [s.did]).some((f) => f.t === '#commit' || f.t === '#sync'))
  const mine = () => framesFor(sub.frames, [s.did]).filter((f) => f.op === 1)
  return { s, sub, mine, start: sub.frames.length }
}

/** Checks an account's frames with a fresh verifier and reports every problem. */
async function verify(t: Context, did: string, frames: Frame[]) {
  const keys = await t.signingKeys(did)
  const verifier = new FirehoseVerifier(async () => keys, () => t.now() * 1000)
  for (const p of await verifier.checkAll(frames)) t.check(false, `${p.t} at seq ${p.seq}: ${p.error}`)
  return verifier
}

/** Waits for a frame of type t after `from` frames, and returns it. */
async function next(sub: Subscription, did: string, t: string, from: number, match: (f: Frame) => boolean = () => true) {
  const find = (fs: Frame[]) => framesFor(fs.slice(from), [did]).find((f) => f.t === t && match(f))
  await sub.waitFor((fs) => !!find(fs))
  return find(sub.frames)
}

/** The commit a getRepo export is rooted in. */
async function exportedCommit(t: Context, did: string): Promise<Commit | undefined> {
  const res = t.ok(await t.query('com.atproto.sync.getRepo', { label: 'getRepo after the writes', setup: true, query: { did } }))
  const bytes = res.bytes as Uint8Array | undefined
  if (!bytes?.length) return undefined
  const { roots, blocks } = await readCar(bytes)
  const block = roots[0] ? blocks.get(roots[0]) : undefined
  return block ? (decode(block) as unknown as Commit) : undefined
}

async function writeHistory(t: Context, s: Session) {
  const auth = { bearer: s.accessJwt }
  // Enough records for an MST of more than one level, in one commit, then single writes deep inside it.
  const writes = Array.from({ length: 60 }, (_, i) => ({ $type: 'com.atproto.repo.applyWrites#create', collection: NOTE, rkey: `n${String(i).padStart(3, '0')}`, value: note(String(i)) }))
  t.ok(await t.procedure('com.atproto.repo.applyWrites', { label: 'applyWrites with 60 creates', setup: true, auth, body: { repo: s.did, writes } }))
  t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord over n017', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'n017', record: note('changed') } }))
  t.ok(await t.procedure('com.atproto.repo.deleteRecord', { label: 'deleteRecord n042', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'n042' } }))
  const mixed = [
    { $type: 'com.atproto.repo.applyWrites#create', collection: NOTE, rkey: 'm1', value: note('m1') },
    { $type: 'com.atproto.repo.applyWrites#update', collection: NOTE, rkey: 'n005', value: note('batched') },
    { $type: 'com.atproto.repo.applyWrites#delete', collection: NOTE, rkey: 'n050' },
  ]
  t.ok(await t.procedure('com.atproto.repo.applyWrites', { label: 'applyWrites with a create, an update and a delete', setup: true, auth, body: { repo: s.did, writes: mixed } }))
}

export default suite('sync.verify', [
  happy(
    "a repo's commits verify as a relay checks them, inversion included",
    async (t) => {
      const { s, sub, mine, start } = await followed(t, 'vfwrites')
      await writeHistory(t, s)
      // One commit for each of the four writes, after whatever started the account's chain.
      const written = () => framesFor(sub.frames.slice(start), [s.did]).filter((f) => f.t === '#commit')
      await sub.waitFor(() => written().length >= 4)
      await t.recordFrames('event', written())
      const verifier = await verify(t, s.did, mine())
      t.check(written().length === 4, `The stream sent ${written().length} commits for 4 writes.`)

      // The first commit has nothing to invert to. Each of the four writes after it is checked by inversion.
      t.check(verifier.inverted >= 4, `Only ${verifier.inverted} commits were checked by inverting their ops.`)
      const state = verifier.state(s.did)
      const latest = t.ok(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit after the writes', setup: true, query: { did: s.did } }))
      t.check(latest.body?.cid === state?.commit && latest.body?.rev === state?.rev, `getLatestCommit gives ${latest.body?.cid} at ${latest.body?.rev}, the stream's last commit is ${state?.commit} at ${state?.rev}.`)
      const exported = await exportedCommit(t, s.did)
      t.check(exported?.rev === state?.rev && String(exported?.data) === state?.data, `getRepo is at ${exported?.rev} with data ${exported?.data}, the stream's last commit is at ${state?.rev} with data ${state?.data}.`)
    },
    plc,
  ),

  happy(
    'a new account sends #identity, #account and the start of a chain the verifier accepts',
    async (t) => {
      const { s, sub, mine } = await followed(t, 'vfnew')
      await sub.waitFor(() => mine().some((f) => f.t === '#account'))
      const types = mine().map((f) => f.t)
      await t.recordFrames('event', mine())
      await verify(t, s.did, mine())
      t.check(types.includes('#identity'), `The new account sent ${types.join(', ')}, with no #identity.`)
      const account = mine().find((f) => f.t === '#account')
      t.check(account?.body.active === true, `The #account event says active is ${account?.body.active}.`)
      const identity = mine().find((f) => f.t === '#identity')
      t.check(identity?.body.handle === undefined || identity.body.handle === s.handle, `The #identity event gives the handle ${identity?.body.handle}, the account's is ${s.handle}.`)
    },
    plc,
  ),

  happy(
    'a handle change sends #identity with the new handle',
    async (t) => {
      const { s, sub, mine } = await followed(t, 'vfhandle')
      const from = sub.frames.length
      const handle = t.handle('vfhandle2')
      t.ok(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: s.accessJwt }, body: { handle } }))
      const identity = await next(sub, s.did, '#identity', from)
      await t.recordFrames('event', identity ? [identity] : [])
      t.check(identity, 'No #identity event after the handle change.')
      t.check(!identity || identity.body.handle === handle, `The #identity event gives the handle ${identity?.body.handle}, the new one is ${handle}.`)
      await verify(t, s.did, mine())
    },
    plc,
  ),

  happy(
    'deactivating and activating send #account events, and the chain still verifies after',
    async (t) => {
      const { s, sub, mine } = await followed(t, 'vfactive')
      const auth = { bearer: s.accessJwt }
      let from = sub.frames.length
      t.ok(await t.procedure('com.atproto.server.deactivateAccount', { auth, body: {} }))
      const off = await next(sub, s.did, '#account', from)
      t.check(off?.body.active === false && off.body.status === 'deactivated', `After deactivating, the #account event says active ${off?.body.active}, status ${off?.body.status}.`)
      from = sub.frames.length
      t.ok(await t.procedure('com.atproto.server.activateAccount', { auth }))
      const on = await next(sub, s.did, '#account', from)
      t.check(on?.body.active === true, `After activating, the #account event says active ${on?.body.active}.`)
      t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord after activating', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'after', record: note('after') } }))
      await next(sub, s.did, '#commit', from)
      await t.recordFrames(
        'event',
        mine().filter((f) => f.t === '#account'),
      )
      await verify(t, s.did, mine())
    },
    plc,
  ),

  happy(
    'the PDS asks the relay to crawl it',
    async (t) => {
      // A PDS sends requestCrawl to its crawlers once it has events to sequence, and the reference at most every 20
      // minutes after that, so this account's own creation is enough for one to have been sent since the PDS started.
      const relay = await t.service('relay')
      const s = await t.createAccount('vfcrawl')
      // The name the PDS goes by on the network, from the endpoint in the account's DID document.
      const endpoint = (await t.plcData(s.did)).services?.atproto_pds?.endpoint
      const host = endpoint ? new URL(endpoint).hostname : new URL(t.target.url).hostname
      const until = Date.now() + 10_000
      let calls = await relay.calls('com.atproto.sync.requestCrawl')
      while (!calls.some((c) => (c.body as { hostname?: string })?.hostname === host) && Date.now() < until) {
        await Bun.sleep(200)
        calls = await relay.calls('com.atproto.sync.requestCrawl')
      }
      const mine = calls.filter((c) => (c.body as { hostname?: string })?.hostname === host)
      t.check(mine.length > 0, `The relay received no requestCrawl for ${host}. It received ${calls.map((c) => JSON.stringify(c.body)).join(', ') || 'none'}.`)
      t.check(mine.every((c) => c.method === 'POST'), 'requestCrawl came as something other than a POST.')
    },
    { needs: ['stubs' as const, 'tls' as const, 'relay' as const] },
  ),
])
