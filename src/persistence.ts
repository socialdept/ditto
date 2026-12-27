// The persistence scenarios, built once for each operator action: a restart (persistence.restart), and a backup with
// the data emptied and the backup restored (persistence.backup). What a PDS stored before the action must be there
// after it, its sessions and emailed codes must still work, and its firehose must carry on from where it was.

import { framesFor, type Frame } from './firehose.ts'
import type { OperatorAction } from './operator.ts'
import { happy, type Context } from './scenario.ts'
import { differences, snapshot, type SnapshotFixture } from './snapshot.ts'

/** A 1x1 transparent PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const NOTE = 'com.example.ditto.note'
const RESET = /reset/i

const commits = (frames: Frame[], did: string) => framesFor(frames, [did]).filter((f) => f.t === '#commit')

/**
 * Fills the PDS with what a snapshot reads: two accounts with a profile, posts, a post with an image, preferences and
 * an app password, an invite code for one, a taken-down record, and the other account deactivated.
 */
async function populate(t: Context): Promise<SnapshotFixture & { writer: { did: string; accessJwt: string } }> {
  const fixture: SnapshotFixture = { accounts: [], takenDown: [] }
  let writer = { did: '', accessJwt: '' }
  for (const name of ['pstalice', 'pstbob']) {
    const s = await t.createAccount(name)
    const auth = { bearer: s.accessJwt }
    const write = (label: string, body: Record<string, unknown>) => t.procedure('com.atproto.repo.createRecord', { label, setup: true, auth, body: { repo: s.did, ...body } })
    t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord profile', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: name } } }))
    for (let i = 0; i < 3; i++) t.ok(await write(`createRecord post ${i}`, { collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: `${name} ${i}`, createdAt: new Date().toISOString() } }))
    const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { setup: true, auth, bytes: { data: PNG, type: 'image/png' } }))
    t.ok(
      await write('createRecord image post', {
        collection: 'app.bsky.feed.post',
        record: { $type: 'app.bsky.feed.post', text: `${name} image`, createdAt: new Date().toISOString(), embed: { $type: 'app.bsky.embed.images', images: [{ alt: '', image: up.body.blob, aspectRatio: { width: 1, height: 1 } }] } },
      }),
    )
    t.ok(await t.procedure('app.bsky.actor.putPreferences', { setup: true, auth, body: { preferences: [{ $type: 'app.bsky.actor.defs#adultContentPref', enabled: name === 'pstalice' }] } }))
    // App passwords are checked when the PDS has them. server.lifecycle judges a PDS that does not.
    const app = await t.procedure('com.atproto.server.createAppPassword', { setup: true, auth, body: { name: 'persistence' } })
    fixture.accounts.push({ did: s.did, handle: s.handle, password: s.password, appPassword: app.status === 200 ? app.body.password : undefined })
    if (name === 'pstalice') {
      writer = s
      t.ok(await t.procedure('com.atproto.server.createInviteCode', { setup: true, auth: t.admin(), body: { useCount: 3, forAccount: s.did } }))
    } else {
      const posts = t.ok(await t.query('com.atproto.repo.listRecords', { setup: true, query: { repo: s.did, collection: 'app.bsky.feed.post' } }))
      const taken = posts.body.records[0]
      // Record takedowns are checked when the PDS has them. admin.moderation judges a PDS that does not.
      const takedown = await t.procedure('com.atproto.admin.updateSubjectStatus', {
        setup: true,
        auth: t.admin(),
        body: { subject: { $type: 'com.atproto.repo.strongRef', uri: taken.uri, cid: taken.cid }, takedown: { applied: true, ref: 'persistence' } },
      })
      if (takedown.status === 200) fixture.takenDown!.push(taken.uri)
      t.ok(await t.procedure('com.atproto.server.deactivateAccount', { setup: true, auth, body: {} }))
    }
  }
  return { ...fixture, writer }
}

/** The scenarios for one operator action. */
export function persistenceScenarios(action: Exclude<OperatorAction, 'measure' | 'limits'>) {
  const after = action === 'restart' ? 'a restart' : 'a backup and restore'
  return [
    happy(
      `accounts, repos, blobs, takedowns and invite codes are the same after ${after}`,
      async (t) => {
        const fixture = await populate(t)
        const before = await snapshot(t.target, fixture)
        await t.operate(action)
        const now = await snapshot(t.target, fixture)
        const changed = differences(before, now)
        t.check(!changed.length, `What the PDS holds changed after ${after}:\n${changed.join('\n')}`)
        const w = fixture.writer
        t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `createRecord after ${after}`, auth: { bearer: w.accessJwt }, body: { repo: w.did, collection: NOTE, record: { $type: NOTE, body: 'after' } } }))
      },
      { needs: [action, 'admin'] },
    ),

    happy(
      `sessions and app password sessions still work after ${after}`,
      async (t) => {
        const s = await t.createAccount('pstsess')
        // App password sessions are checked when the PDS has app passwords. server.lifecycle judges a PDS that does not.
        const app = await t.procedure('com.atproto.server.createAppPassword', { setup: true, auth: { bearer: s.accessJwt }, body: { name: 'persistence' } })
        const appSession = app.status === 200 ? t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the app password', setup: true, body: { identifier: s.handle, password: app.body.password } })) : undefined
        await t.operate(action)
        t.ok(await t.query('com.atproto.server.getSession', { label: 'getSession with the access token', auth: { bearer: s.accessJwt } }))
        const refreshed = t.ok(await t.procedure('com.atproto.server.refreshSession', { label: 'refreshSession with the refresh token', auth: { bearer: s.refreshJwt } }))
        t.ok(await t.query('com.atproto.server.getSession', { label: 'getSession with the new access token', auth: { bearer: refreshed.body.accessJwt } }))
        if (appSession) {
          t.ok(await t.query('com.atproto.server.getSession', { label: 'getSession with the app password session', auth: { bearer: appSession.body.accessJwt } }))
          t.ok(await t.procedure('com.atproto.server.refreshSession', { label: 'refreshSession with the app password session', auth: { bearer: appSession.body.refreshJwt } }))
        }
      },
      { needs: [action] },
    ),

    happy(
      `the firehose carries on from its last seq after ${after}`,
      async (t) => {
        const live = await t.subscribe()
        const s = await t.createAccount('pstfire')
        const auth = { bearer: s.accessJwt }
        t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord before', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'before', record: { $type: NOTE, body: 'before' } } }))
        await live.waitFor((fs) => commits(fs, s.did).some((f) => f.body.ops?.some((o: { path: string }) => o.path.endsWith('/before'))))
        const seqs = framesFor(live.frames, [s.did]).map((f) => Number(f.body.seq)).filter(Number.isFinite)
        t.check(seqs.length > 0, 'The firehose sent no events for the account before the action.')
        const last = Math.max(...seqs)

        await t.operate(action)
        t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord after', setup: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'after', record: { $type: NOTE, body: 'after' } } }))
        const replay = await t.subscribe(last)
        await replay.waitFor((fs) => commits(fs, s.did).some((f) => f.body.ops?.some((o: { path: string }) => o.path.endsWith('/after'))))
        const events = framesFor(replay.frames, [s.did])
        await t.recordFrames('event from the cursor', events)
        const replayed = events.map((f) => Number(f.body.seq))
        t.check(events.length > 0, `A subscription from cursor ${last} sent no events for the account after ${after}.`)
        t.check(
          replayed.every((seq) => seq > last),
          `A subscription from cursor ${last} sent seqs ${replayed.join(', ')}, which should all be above the cursor.`,
        )
        t.check(
          replayed.every((seq, i) => i === 0 || seq > replayed[i - 1]!),
          `The seqs ${replayed.join(', ')} do not increase.`,
        )
        t.check(
          commits(events, s.did).some((f) => f.body.ops?.some((o: { path: string }) => o.path.endsWith('/after'))),
          'The commit written after the action is not on the firehose.',
        )
      },
      { needs: [action, 'plc'] },
    ),

    happy(
      `an emailed password reset code still works after ${after}`,
      async (t) => {
        const s = await t.createAccount('pstmail')
        const mark = await t.mailMark(s.email)
        t.ok(await t.procedure('com.atproto.server.requestPasswordReset', { setup: true, body: { email: s.email } }))
        const token = await t.mailCode(s.email, mark, RESET)
        await t.operate(action)
        const password = t.password('pstmail-new')
        t.ok(await t.procedure('com.atproto.server.resetPassword', { body: { token, password } }))
        t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the new password', body: { identifier: s.handle, password } }))
      },
      { needs: [action, 'mail'] },
    ),
  ]
}
