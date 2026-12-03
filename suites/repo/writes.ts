import { happy, sad, suite, type Call, type Context } from '../../src/scenario.ts'

const NOTE = 'com.example.ditto.note'
const note = (body: string) => ({ $type: NOTE, body })
const W = 'com.atproto.repo.applyWrites#'

/**
 * Sends two calls at once and records them with the accepted one first, since which one wins differs from run to run.
 */
async function race(t: Context, calls: [() => Promise<Call>, () => Promise<Call>]) {
  const results = await Promise.all(calls.map((c) => c()))
  const sorted = [...results].sort((a, b) => a.status - b.status)
  for (const r of sorted) t.keep(r)
  return sorted
}

export default suite('repo.writes', [
  happy('applyWrites creates, updates and deletes in one commit', async (t) => {
    const s = await t.createAccount('batch')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'old', record: note('old') } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'edit', record: note('before') } }))
    const res = t.ok(
      await t.procedure('com.atproto.repo.applyWrites', {
        auth,
        body: {
          repo: s.did,
          writes: [
            { $type: `${W}create`, collection: NOTE, rkey: 'new', value: note('new') },
            { $type: `${W}update`, collection: NOTE, rkey: 'edit', value: note('after') },
            { $type: `${W}delete`, collection: NOTE, rkey: 'old' },
          ],
        },
      }),
    )
    t.check(res.body.results?.length === 3, 'applyWrites did not return 3 results.')
    t.check(res.body.commit?.cid && res.body.commit?.rev, 'applyWrites returned no commit.')
    const list = t.ok(await t.query('com.atproto.repo.listRecords', { query: { repo: s.did, collection: NOTE, reverse: true } }))
    const keys = list.body.records.map((r: { uri: string }) => r.uri.split('/').pop())
    t.check(keys.join(',') === 'edit,new', `Records after applyWrites: ${keys.join(',')}.`)
  }),

  happy('applyWrites creates without an rkey', async (t) => {
    const s = await t.createAccount('autokey')
    const res = t.ok(await t.procedure('com.atproto.repo.applyWrites', { auth: { bearer: s.accessJwt }, body: { repo: s.did, writes: [{ $type: `${W}create`, collection: NOTE, value: note('x') }] } }))
    t.check(res.body.results?.[0]?.uri, 'The create result has no uri.')
  }),

  happy('applyWrites answers the validationStatus of each write', async (t) => {
    const s = await t.createAccount('statuses')
    const res = t.ok(
      await t.procedure('com.atproto.repo.applyWrites', {
        auth: { bearer: s.accessJwt },
        body: {
          repo: s.did,
          writes: [
            { $type: `${W}create`, collection: 'app.bsky.feed.post', value: { $type: 'app.bsky.feed.post', text: 'hi', createdAt: '2026-11-28T00:00:00.000Z' } },
            { $type: `${W}create`, collection: NOTE, value: note('x') },
          ],
        },
      }),
    )
    const statuses = res.body.results?.map((r: { validationStatus?: string }) => r.validationStatus).join(',')
    t.check(statuses === 'valid,unknown', `The statuses are ${statuses}.`)
  }),

  happy('putRecord with the current swapRecord succeeds', async (t) => {
    const s = await t.createAccount('swapok')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.putRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('2'), swapRecord: first.body.cid } }))
  }),

  happy('createRecord with the current swapCommit succeeds', async (t) => {
    const s = await t.createAccount('commitok')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord with swapCommit', auth, body: { repo: s.did, collection: NOTE, record: note('2'), swapCommit: first.body.commit.cid } }))
  }),

  happy('putRecord with swapRecord null creates only when missing', async (t) => {
    const s = await t.createAccount('swapnull')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord when missing', auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('1'), swapRecord: null } }))
    t.fails(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord when present', auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('2'), swapRecord: null } }), 400, 'InvalidSwap')
  }),

  sad('putRecord with a stale swapRecord is InvalidSwap', async (t) => {
    const s = await t.createAccount('swapbad')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord moves it on', auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('2') } }))
    t.fails(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord with the old CID', auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('3'), swapRecord: first.body.cid } }), 400, 'InvalidSwap')
  }),

  sad('deleteRecord with a stale swapRecord is InvalidSwap', async (t) => {
    const s = await t.createAccount('delswap')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.putRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', record: note('2') } }))
    t.fails(await t.procedure('com.atproto.repo.deleteRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'x', swapRecord: first.body.cid } }), 400, 'InvalidSwap')
  }),

  sad('createRecord with a stale swapCommit is InvalidSwap', async (t) => {
    const s = await t.createAccount('commitbad')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, record: note('2') } }))
    t.fails(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord with the old commit', auth, body: { repo: s.did, collection: NOTE, record: note('3'), swapCommit: first.body.commit.cid } }), 400, 'InvalidSwap')
  }),

  sad('applyWrites with a stale swapCommit is InvalidSwap and writes nothing', async (t) => {
    const s = await t.createAccount('batchswap')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'a', record: note('1') } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'b', record: note('2') } }))
    t.fails(
      await t.procedure('com.atproto.repo.applyWrites', { auth, body: { repo: s.did, swapCommit: first.body.commit.cid, writes: [{ $type: `${W}create`, collection: NOTE, rkey: 'c', value: note('3') }] } }),
      400,
      'InvalidSwap',
    )
    t.fails(await t.query('com.atproto.repo.getRecord', { label: 'getRecord of the refused write', query: { repo: s.did, collection: NOTE, rkey: 'c' } }), 400, 'RecordNotFound')
  }),

  sad('applyWrites with one invalid write writes nothing', async (t) => {
    const s = await t.createAccount('atomic')
    const auth = { bearer: s.accessJwt }
    const res = await t.procedure('com.atproto.repo.applyWrites', {
      auth,
      body: {
        repo: s.did,
        writes: [
          { $type: `${W}create`, collection: NOTE, rkey: 'good', value: note('ok') },
          { $type: `${W}create`, collection: 'app.bsky.feed.post', rkey: 'bad', value: { $type: 'app.bsky.feed.post', text: 42 } },
        ],
      },
    })
    t.check(res.status === 400, `Expected 400, got ${res.status}.`)
    t.fails(await t.query('com.atproto.repo.getRecord', { label: 'getRecord of the valid half', query: { repo: s.did, collection: NOTE, rkey: 'good' } }), 400, 'RecordNotFound')
  }),

  sad('applyWrites refuses an update of a record that does not exist', async (t) => {
    const s = await t.createAccount('updnone')
    const res = await t.procedure('com.atproto.repo.applyWrites', { auth: { bearer: s.accessJwt }, body: { repo: s.did, writes: [{ $type: `${W}update`, collection: NOTE, rkey: 'none', value: note('x') }] } })
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),

  sad('applyWrites refuses an unknown write type', async (t) => {
    const s = await t.createAccount('badtype')
    t.fails(await t.procedure('com.atproto.repo.applyWrites', { auth: { bearer: s.accessJwt }, body: { repo: s.did, writes: [{ $type: `${W}upsert`, collection: NOTE, rkey: 'x', value: note('x') }] } }), 400)
  }),

  sad('applyWrites refuses more than 200 writes', async (t) => {
    const s = await t.createAccount('toomany')
    const writes = Array.from({ length: 201 }, (_, i) => ({ $type: `${W}create`, collection: NOTE, rkey: `k${i}`, value: note(String(i)) }))
    t.fails(await t.procedure('com.atproto.repo.applyWrites', { auth: { bearer: s.accessJwt }, body: { repo: s.did, writes } }), 400)
  }),

  sad('two writes racing on one swapCommit land only once', async (t) => {
    const s = await t.createAccount('race')
    const auth = { bearer: s.accessJwt }
    const first = t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord to start from', auth, body: { repo: s.did, collection: NOTE, rkey: 'start', record: note('start') } }))
    const swapCommit = first.body.commit.cid
    const write = (rkey: string) => () =>
      t.procedure('com.atproto.repo.createRecord', { label: 'createRecord racing on the same swapCommit', quiet: true, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(rkey), swapCommit } })
    const [won, lost] = await race(t, [write('left'), write('right')])
    t.ok(won!)
    // createRecord declares InvalidSwap for a swapCommit that is no longer the current commit.
    t.fails(lost!, 400, 'InvalidSwap')
    const list = t.ok(await t.query('com.atproto.repo.listRecords', { label: 'listRecords after the race', query: { repo: s.did, collection: NOTE }, ignore: ['records'] }))
    t.check(list.body.records?.length === 2, `The repo holds ${list.body.records?.length} records, the starting one and one winner were expected.`)
  }),

  sad('two creates racing for one rkey with swapRecord null land only once', async (t) => {
    const s = await t.createAccount('racekey')
    const auth = { bearer: s.accessJwt }
    const put = (body: string) => () =>
      t.procedure('com.atproto.repo.putRecord', { label: 'putRecord racing for the same rkey', quiet: true, auth, body: { repo: s.did, collection: NOTE, rkey: 'only', record: note(body), swapRecord: null } })
    const [won, lost] = await race(t, [put('left'), put('right')])
    t.ok(won!)
    // putRecord declares InvalidSwap for a swapRecord that does not match, and null means the record must not exist.
    t.fails(lost!, 400, 'InvalidSwap')
  }),
])
