// subscribeRepos events. Every scenario here that makes an account also has its frames checked the way a relay checks
// them, by Context.verifyStreams after it passes (src/verify-firehose.ts).

import { framesFor, type Frame } from '../../src/firehose.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const NOTE = 'com.example.ditto.note'
const plc = { needs: ['plc' as const] }
const note = (body: string) => ({ $type: NOTE, body })

const commits = (frames: Frame[], did: string) => framesFor(frames, [did]).filter((f) => f.t === '#commit')

/**
 * Creates an account with a subscription already open, and waits for the account's own events to pass, so a scenario
 * sees only what its writes send. after() returns the frames since then.
 */
async function quietAccount(t: Context, name: string) {
  const sub = await t.subscribe()
  const s = await t.createAccount(name)
  await sub.waitFor((fs) => commits(fs, s.did).length >= 1, { settle: 600 })
  const mark = sub.frames.length
  return { s, sub, after: () => sub.frames.slice(mark) }
}


export default suite('sync.firehose', [
  happy(
    'a new account sends its identity, account and first commit',
    async (t) => {
      const sub = await t.subscribe()
      const s = await t.createAccount('fhnew')
      await sub.waitFor((fs) => framesFor(fs, [s.did]).some((f) => f.t === '#account'))
      const mine = framesFor(sub.frames, [s.did])
      await t.recordFrames('event', mine)
      t.check(mine.some((f) => f.t === '#identity'), 'No #identity event for the new account.')
      const account = mine.find((f) => f.t === '#account')
      t.check(account?.body.active === true, `The #account event says active is ${account?.body.active}.`)
    },
    plc,
  ),

  happy(
    'each write sends a signed commit with its ops',
    async (t) => {
      const { s, sub, after } = await quietAccount(t, 'fhwrite')
      const auth = { bearer: s.accessJwt }
      t.ok(await t.procedure('com.atproto.repo.createRecord', { setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'w1', record: note('one') } }))
      t.ok(await t.procedure('com.atproto.repo.putRecord', { setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'w1', record: note('two') } }))
      t.ok(await t.procedure('com.atproto.repo.deleteRecord', { setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'w1' } }))
      await sub.waitFor(() => commits(after(), s.did).length >= 3)
      const mine = commits(after(), s.did)
      await t.recordFrames('event', mine)
      const actions = mine.map((f) => f.body.ops?.map((o: { action: string }) => o.action).join('+')).join(', ')
      t.check(actions === 'create, update, delete', `The commits carry ${actions}.`)
    },
    plc,
  ),

  happy(
    'commits chain: each since is the previous rev',
    async (t) => {
      const { s, sub, after } = await quietAccount(t, 'fhchain')
      const auth = { bearer: s.accessJwt }
      for (const rkey of ['c1', 'c2', 'c3']) {
        t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `create ${rkey}`, setup: true, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(rkey) } }))
      }
      await sub.waitFor(() => commits(after(), s.did).length >= 3)
      const mine = commits(after(), s.did)
      await t.recordFrames('event', mine)
      for (let i = 1; i < mine.length; i++) {
        t.check(mine[i]!.body.since === mine[i - 1]!.body.rev, `Commit ${i + 1} has since ${mine[i]!.body.since}, the previous rev is ${mine[i - 1]!.body.rev}.`)
        t.check(mine[i]!.body.seq > mine[i - 1]!.body.seq, 'Sequence numbers do not increase.')
      }
    },
  ),

  happy(
    'applyWrites sends one commit with every op',
    async (t) => {
      const { s, sub, after } = await quietAccount(t, 'fhbatch')
      // Writes are setup steps: their responses are compared in the repo suites, the events here.
      const writes = ['b1', 'b2', 'b3'].map((rkey) => ({ $type: 'com.atproto.repo.applyWrites#create', collection: NOTE, rkey, value: note(rkey) }))
      t.ok(await t.procedure('com.atproto.repo.applyWrites', { setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, writes } }))
      await sub.waitFor(() => commits(after(), s.did).length >= 1)
      const mine = commits(after(), s.did)
      await t.recordFrames('event', mine)
      t.check(mine.length === 1 && mine[0]!.body.ops?.length === 3, `applyWrites sent ${mine.length} commits with ${mine.map((f) => f.body.ops?.length).join(', ')} ops.`)
    },
    plc,
  ),

  happy('a cursor replays the events after it', async (t) => {
    const { s, sub: live, after } = await quietAccount(t, 'fhreplay')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create r1', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'r1', record: note('r1') } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create r2', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'r2', record: note('r2') } }))
    await live.waitFor(() => commits(after(), s.did).length >= 2)
    const [first, second] = commits(after(), s.did)
    t.check(first && second, 'The live subscription did not see both commits.')
    const replay = await t.subscribe(first!.body.seq)
    await replay.waitFor((fs) => commits(fs, s.did).length >= 1)
    const mine = commits(replay.frames, s.did)
    await t.recordFrames('replayed', mine)
    t.check(mine[0]?.body.seq === second!.body.seq, `The replay starts at seq ${mine[0]?.body.seq}, the event after the cursor is ${second!.body.seq}.`)
  }),

  happy('without a cursor only new events arrive', async (t) => {
    // Event stream spec: with no cursor, the server starts at the current stream position.
    const { s, sub: live, after } = await quietAccount(t, 'fhnow')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create before subscribing', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'before', record: note('before') } }))
    await live.waitFor(() => commits(after(), s.did).length >= 1)
    const before = commits(after(), s.did)[0]!.body.seq as number
    const fresh = await t.subscribe()
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create after subscribing', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'after', record: note('after') } }))
    await fresh.waitFor((fs) => commits(fs, s.did).length >= 1)
    const seqs = fresh.frames.filter((f) => f.op === 1 && typeof f.body.seq === 'number').map((f) => f.body.seq as number)
    await t.recordFrames('event', commits(fresh.frames, s.did))
    t.check(seqs.every((seq) => seq > before), `The subscription without a cursor sent seq ${Math.min(...seqs)}, from before it opened at ${before}.`)
    t.check(seqs.every((seq, i) => i === 0 || seq > seqs[i - 1]!), `Sequence numbers do not increase: ${seqs.join(', ')}.`)
  }),

  happy('a cursor of 0 replays from the oldest event', async (t) => {
    // Event stream spec: with cursor 0 the server starts at the oldest available seq and sends the whole backfill window.
    const { s, sub: live, after } = await quietAccount(t, 'fhzero')
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create r1', setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'r1', record: note('r1') } }))
    await live.waitFor(() => commits(after(), s.did).length >= 1)
    const mine = commits(after(), s.did)[0]!.body.seq as number
    const replay = await t.subscribe(0)
    await replay.waitFor((fs) => fs.some((f) => f.op !== 1 || f.body.seq >= mine), { timeout: 30000 })
    const first = replay.frames[0]
    await t.recordFrames('first', first ? [first] : [])
    t.check(first?.op === 1 && typeof first.body.seq === 'number', `The replay starts with ${first?.op === 1 ? first.t : `an error, ${first?.body.error}`}.`)
    t.check(first?.body.seq <= mine, `The replay starts at seq ${first?.body.seq}, after the write at ${mine}.`)
    t.check(replay.frames.some((f) => f.body.seq === mine), `The replay did not reach the write at seq ${mine}.`)
  }),

  happy(
    'a cursor older than the backfill window gets OutdatedCursor, then the oldest events kept',
    async (t) => {
      // Event stream spec: the first message is an info saying the cursor is too old, then the stream starts at the
      // oldest available seq. The reference keeps one day by default. Moving the clock 8 days puts an old cursor outside
      // the window of a PDS keeping up to a week, and a PDS keeping more is skipped.
      const { s, sub: live, after } = await quietAccount(t, 'fhold')
      const auth = { bearer: s.accessJwt }
      t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create before the move', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'old', record: note('old') } }))
      await live.waitFor(() => commits(after(), s.did).length >= 1)
      const old = commits(after(), s.did)[0]!.body.seq as number
      await t.advanceClock(8 * 24 * 3600)
      // A new session, since the one from before the move has expired.
      const login = t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession after the move', setup: true, body: { identifier: s.did, password: s.password } }))
      t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'create after the move', setup: true, auth: { bearer: login.body.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'new', record: note('new') } }))
      await live.waitFor(() => commits(after(), s.did).length >= 2)
      const fresh = commits(after(), s.did)[1]!.body.seq as number
      const replay = await t.subscribe(old - 1)
      await replay.waitFor((fs) => fs.some((f) => f.op === 1 && f.body.seq >= fresh), { timeout: 15000 })
      const first = replay.frames[0]
      if (first?.op === 1 && first.body.seq === old) t.skip('The PDS still holds events from 8 days ago, so the cursor is inside its backfill window.')
      await t.recordFrames('first', first ? [first] : [])
      t.check(first?.op === 1 && first.t === '#info' && first.body.name === 'OutdatedCursor', `The replay starts with ${first?.t ?? first?.body.error ?? 'nothing'}${first?.body.name ? ` ${first.body.name}` : ''}, not an #info OutdatedCursor.`)
      const seqs = replay.frames.filter((f) => f.op === 1 && typeof f.body.seq === 'number').map((f) => f.body.seq as number)
      t.check(!seqs.includes(old), `The replay sent seq ${old}, an event from before the backfill window.`)
      t.check(seqs.includes(fresh), `The replay did not reach seq ${fresh}, the write after the move.`)
    },
    { needs: ['plc', 'clock'] },
  ),

  sad('a cursor ahead of the server is FutureCursor', async (t) => {
    const sub = await t.subscribe(Number.MAX_SAFE_INTEGER)
    await sub.waitFor((fs) => fs.some((f) => f.op !== 1), { timeout: 4000, settle: 0 })
    const errors = sub.frames.filter((f) => f.op !== 1)
    await t.recordFrames('error', errors)
    t.check(errors[0]?.body.error === 'FutureCursor', `The server answered ${errors[0]?.body.error ?? 'no error frame'}.`)
  }),

  happy(
    'a takedown sends an inactive account event',
    async (t) => {
      const { s, sub, after } = await quietAccount(t, 'fhtake')
      t.ok(await t.procedure('com.atproto.admin.updateSubjectStatus', { auth: t.admin(), body: { subject: { $type: 'com.atproto.admin.defs#repoRef', did: s.did }, takedown: { applied: true, ref: 'ditto-takedown' } } }))
      await sub.waitFor(() => framesFor(after(), [s.did]).some((f) => f.t === '#account'))
      const mine = framesFor(after(), [s.did])
      await t.recordFrames('event', mine)
      const account = mine.find((f) => f.t === '#account')
      t.check(account?.body.active === false && account.body.status === 'takendown', `The #account event says active ${account?.body.active}, status ${account?.body.status}.`)
    },
    { needs: ['admin'] },
  ),
])
