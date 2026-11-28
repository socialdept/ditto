import { framesFor, type Frame } from '../../src/firehose.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'
import { verifyCommitFrame } from '../../src/verify.ts'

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

async function checkCommits(t: Context, frames: Frame[], did: string) {
  const key = await t.signingKey(did)
  for (const f of commits(frames, did)) {
    const res = await verifyCommitFrame(f.body, key)
    t.check(res.ok, `The commit at rev ${f.body.rev} does not verify: ${!res.ok && res.error}`)
  }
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
      await checkCommits(t, after(), s.did)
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
      await checkCommits(t, after(), s.did)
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
