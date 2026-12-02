import { happy, sad, suite, type Context } from '../../src/scenario.ts'

// Permissioned spaces (com.atproto.space.*, the 0.4.600 beta). Each member's records in a space live in the member's
// own repo for that space, on the member's own PDS. Writes need no membership: access is checked when a syncer reads.

const SPACE_TYPE = 'com.example.ditto.group'
const NOTE = 'com.example.ditto.note'
const OTHER = 'com.example.ditto.other'
const POLICY = { $type: 'com.atproto.memberspace.policy' }

type Session = { did: string; accessJwt: string }

const record = (collection = NOTE, text = 'hello') => ({ $type: collection, text, createdAt: new Date().toISOString() })
const auth = (s: Session) => ({ bearer: s.accessJwt })

/** Creates a space governed by `authority`, returning its space ref. */
async function createSpace(t: Context, authority: Session, skey?: string): Promise<string> {
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', { label: 'createSpace', setup: true, auth: auth(authority), body: { spaceType: SPACE_TYPE, policy: POLICY, ...(skey ? { skey } : {}) } }))
  t.check(typeof res.body?.space === 'string', 'createSpace returned no space.')
  return res.body.space as string
}

function write(t: Context, s: Session, space: string, opts: { rkey?: string; collection?: string; value?: unknown; label?: string; setup?: boolean; validate?: boolean } = {}) {
  const collection = opts.collection ?? NOTE
  return t.procedure('com.atproto.space.createRecord', {
    label: opts.label ?? 'createRecord',
    setup: opts.setup,
    auth: auth(s),
    body: { space, repo: s.did, collection, ...(opts.rkey ? { rkey: opts.rkey } : {}), record: opts.value ?? record(collection), ...(opts.validate !== undefined ? { validate: opts.validate } : {}) },
  })
}

const getRecord = (t: Context, s: Session, space: string, rkey: string, label = 'getRecord') =>
  t.query('com.atproto.space.getRecord', { label, auth: auth(s), query: { space, repo: s.did, collection: NOTE, rkey } })

const listRecords = (t: Context, s: Session, space: string, query: Record<string, string | number> = {}, label = 'listRecords') =>
  t.query('com.atproto.space.listRecords', { label, auth: auth(s), query: { space, repo: s.did, ...query } })

/** A space governed by one account, and a second account on the same PDS that writes in it. */
async function setup(t: Context, name: string) {
  const authority = await t.createAccount(`${name}a`)
  const member = await t.createAccount(`${name}m`)
  return { authority, member, space: await createSpace(t, authority) }
}

const rkeys = (body: { records?: { rkey: string }[] }) => (body.records ?? []).map((r) => r.rkey)

export default suite('space.records', [
  happy('createRecord writes to the caller\'s own repo in the space and getRecord reads it back', async (t) => {
    const { member, space } = await setup(t, 'sprw')
    const created = t.ok(await write(t, member, space, { rkey: 'mine', value: record(NOTE, 'hello') }))
    t.check(created.body?.uri === `${space}/${member.did}/${NOTE}/mine`, `createRecord returned ${created.body?.uri}.`)
    const read = t.ok(await getRecord(t, member, space, 'mine'))
    t.check(read.body?.cid === created.body?.cid, 'getRecord gives a different cid from the one createRecord returned.')
    t.check(read.body?.value?.text === 'hello', 'getRecord does not return the record written.')
  }),

  sad('a write to another account\'s repo in the space is refused', async (t) => {
    const { authority, member, space } = await setup(t, 'sprf')
    const target = { space, repo: authority.did }
    const path = { ...target, collection: NOTE, rkey: 'self' }
    const opts = { auth: auth(member) }
    t.fails(await t.procedure('com.atproto.space.createRecord', { ...opts, label: 'createRecord', body: { ...path, record: record() } }), 403, 'Forbidden')
    t.fails(await t.procedure('com.atproto.space.putRecord', { ...opts, label: 'putRecord', body: { ...path, record: record() } }), 403, 'Forbidden')
    t.fails(await t.procedure('com.atproto.space.deleteRecord', { ...opts, label: 'deleteRecord', body: path }), 403, 'Forbidden')
    t.fails(await t.procedure('com.atproto.space.applyWrites', { ...opts, label: 'applyWrites', body: { ...target, writes: [] } }), 403, 'Forbidden')
    t.fails(await t.procedure('com.atproto.space.clearRecords', { ...opts, label: 'clearRecords', body: target }), 403, 'Forbidden')
  }),

  happy('a member writes to a space governed elsewhere without the PDS checking it exists', async (t) => {
    const member = await t.createAccount('sprungov')
    const space = `at:space/did:plc:ditto2222222222222222222/${SPACE_TYPE}/3ditto2222222`
    const created = t.ok(await write(t, member, space, { rkey: 'first' }))
    t.check(t.ok(await getRecord(t, member, space, 'first')).body?.cid === created.body?.cid, 'getRecord gives a different cid.')
  }),

  sad('the authority cannot write to its own space before it is created or after it is deleted', async (t) => {
    const authority = await t.createAccount('sprauth')
    const skey = '3dittoauth222'
    const space = `at:space/${authority.did}/${SPACE_TYPE}/${skey}`
    t.fails(await write(t, authority, space, { label: 'createRecord before createSpace' }), 400, 'SpaceNotFound')
    t.check((await createSpace(t, authority, skey)) === space, 'createSpace returned another space ref for the same skey.')
    t.ok(await write(t, authority, space, { label: 'createRecord after createSpace' }))
    t.ok(await t.procedure('com.atproto.space.deleteSpace', { auth: auth(authority), body: { space } }))
    t.fails(await write(t, authority, space, { label: 'createRecord after deleteSpace' }), 400, 'SpaceNotFound')
  }),

  happy('deleteRecord removes a record, and deleting it again changes nothing', async (t) => {
    const { member, space } = await setup(t, 'sprdel')
    t.ok(await write(t, member, space, { rkey: 'doomed', setup: true }))
    t.ok(await t.procedure('com.atproto.space.deleteRecord', { auth: auth(member), body: { space, repo: member.did, collection: NOTE, rkey: 'doomed' } }))
    t.fails(await getRecord(t, member, space, 'doomed', 'getRecord after deleteRecord'), 400, 'RecordNotFound')
    t.ok(await t.procedure('com.atproto.space.deleteRecord', { label: 'deleteRecord again', auth: auth(member), body: { space, repo: member.did, collection: NOTE, rkey: 'doomed' } }))
  }),

  happy('putRecord creates a record, then replaces it', async (t) => {
    const { member, space } = await setup(t, 'sprput')
    const put = (text: string, label: string) => t.procedure('com.atproto.space.putRecord', { label, auth: auth(member), body: { space, repo: member.did, collection: NOTE, rkey: 'over', record: record(NOTE, text) } })
    const first = t.ok(await put('first', 'putRecord to create'))
    t.check(first.body?.uri === `${space}/${member.did}/${NOTE}/over`, `putRecord returned ${first.body?.uri}.`)
    const second = t.ok(await put('second', 'putRecord to replace'))
    const read = t.ok(await getRecord(t, member, space, 'over'))
    t.check(read.body?.cid === second.body?.cid && read.body?.value?.text === 'second', 'getRecord does not return the replacing record.')
  }),

  happy('applyWrites applies creates, updates and deletes in order and reports each result', async (t) => {
    const { member, space } = await setup(t, 'spraw')
    t.ok(await write(t, member, space, { rkey: 'doomed', setup: true }))
    const create = (rkey: string, text = rkey) => ({ $type: 'com.atproto.space.applyWrites#create', collection: NOTE, rkey, value: record(NOTE, text) })
    const res = t.ok(await t.procedure('com.atproto.space.applyWrites', {
      auth: auth(member),
      body: {
        space,
        repo: member.did,
        writes: [
          create('dependent', 'first'),
          { $type: 'com.atproto.space.applyWrites#update', collection: NOTE, rkey: 'dependent', value: record(NOTE, 'second') },
          create('survivor'),
          { $type: 'com.atproto.space.applyWrites#delete', collection: NOTE, rkey: 'doomed' },
        ],
      },
    }))
    const types = (res.body?.results ?? []).map((r: { $type?: string }) => r.$type?.split('#')[1])
    t.check(JSON.stringify(types) === JSON.stringify(['createResult', 'updateResult', 'createResult', 'deleteResult']), `applyWrites reported ${JSON.stringify(types)}.`)
    const list = t.ok(await listRecords(t, member, space))
    t.check(JSON.stringify(rkeys(list.body).sort()) === JSON.stringify(['dependent', 'survivor']), `listRecords lists ${JSON.stringify(rkeys(list.body))}.`)
    t.check(t.ok(await getRecord(t, member, space, 'dependent')).body?.value?.text === 'second', 'The update in the batch did not apply.')
  }),

  sad('applyWrites refuses a duplicate create in one batch and writes nothing', async (t) => {
    const { member, space } = await setup(t, 'spradup')
    const create = { $type: 'com.atproto.space.applyWrites#create', collection: NOTE, rkey: 'dupe', value: record() }
    t.fails(await t.procedure('com.atproto.space.applyWrites', { auth: auth(member), body: { space, repo: member.did, writes: [create, create] } }), 400, 'RecordAlreadyExists')
    t.fails(await getRecord(t, member, space, 'dupe', 'getRecord after the refused batch'), 400, 'RecordNotFound')
  }),

  sad('applyWrites refuses more than 200 writes', async (t) => {
    const { member, space } = await setup(t, 'spramax')
    const writes = Array.from({ length: 201 }, (_, i) => ({ $type: 'com.atproto.space.applyWrites#create', collection: NOTE, rkey: `w${i}`, value: record() }))
    t.fails(await t.procedure('com.atproto.space.applyWrites', { auth: auth(member), body: { space, repo: member.did, writes } }), 400, 'InvalidRequest')
  }),

  happy('clearRecords deletes every record in the space and leaves the caller\'s other spaces alone', async (t) => {
    const { authority, member, space } = await setup(t, 'sprclr')
    const other = await createSpace(t, authority)
    t.ok(await write(t, member, space, { rkey: 'one', setup: true }))
    t.ok(await write(t, member, space, { rkey: 'two', collection: OTHER, setup: true }))
    t.ok(await write(t, member, other, { rkey: 'kept', setup: true }))
    t.ok(await t.procedure('com.atproto.space.clearRecords', { auth: auth(member), body: { space, repo: member.did } }))
    t.check(rkeys(t.ok(await listRecords(t, member, space, {}, 'listRecords after clearRecords')).body).length === 0, 'clearRecords left records in the space.')
    t.check(JSON.stringify(rkeys(t.ok(await listRecords(t, member, other, {}, 'listRecords in the other space')).body)) === '["kept"]', 'clearRecords changed another space.')
  }),

  sad('a record whose $type differs from its collection is refused', async (t) => {
    const { authority, space } = await setup(t, 'sprtype')
    t.fails(await write(t, authority, space, { value: record(OTHER) }), 400, 'InvalidRequest')
  }),

  happy('a record in a collection with no schema is written with validationStatus unknown', async (t) => {
    const { authority, space } = await setup(t, 'sprunk')
    const res = t.ok(await write(t, authority, space))
    t.check(res.body?.validationStatus === 'unknown', `validationStatus is ${res.body?.validationStatus}.`)
  }),

  sad('a record with no schema is refused when validation is asked for', async (t) => {
    const { authority, space } = await setup(t, 'sprval')
    t.fails(await write(t, authority, space, { validate: true }), 400, 'InvalidRequest')
  }),

  happy('listRecords pages across collections and filters to one', async (t) => {
    const { member, space } = await setup(t, 'sprlist')
    t.ok(await write(t, member, space, { rkey: 'a', setup: true }))
    t.ok(await write(t, member, space, { rkey: 'b', collection: OTHER, setup: true }))
    const first = t.ok(await listRecords(t, member, space, { limit: 1 }, 'listRecords page 1'))
    const second = t.ok(await listRecords(t, member, space, { limit: 1, cursor: first.body?.cursor }, 'listRecords page 2'))
    const third = t.ok(await listRecords(t, member, space, { limit: 1, cursor: second.body?.cursor }, 'listRecords page 3'))
    const pages = [first, second, third].map((p) => rkeys(p.body))
    // The order of collections is the server's own, so only the paging itself is checked.
    const paged = pages.map((p) => p.length).join(',') === '1,1,0' && [...pages[0]!, ...pages[1]!].sort().join() === 'a,b'
    t.check(paged, `The pages list ${JSON.stringify(pages)}, where each of a and b should come on a page of its own.`)
    t.check(third.body?.cursor === undefined, 'The last page still gives a cursor.')
    const filtered = t.ok(await listRecords(t, member, space, { collection: OTHER }, 'listRecords of one collection'))
    t.check(JSON.stringify(rkeys(filtered.body)) === '["b"]', `The filtered listing lists ${JSON.stringify(rkeys(filtered.body))}.`)
  }),

  sad('getRecord of a record that never existed is RecordNotFound', async (t) => {
    const { member, space } = await setup(t, 'sprnone')
    t.fails(await getRecord(t, member, space, 'never'), 400, 'RecordNotFound')
  }),
])
