import { cidForLex } from '@atproto/lex-cbor'
import { jsonToLex } from '@atproto/lexicon'
import { happy, suite, type Context, type Session } from '../../src/scenario.ts'

// Records carrying what the spec allows and the reference's own clients never send, with values from the run's seed.
// The lexicon spec (https://atproto.com/specs/lexicon) says unexpected fields in data that otherwise conforms "should
// be ignored" and that unions are open by default, so validation should be permissive. A record's CID is the hash of
// its DAG-CBOR encoding, so a PDS that drops or changes a field hands back another CID.

const POST = 'app.bsky.feed.post'
/** A collection no lexicon defines, so the PDS stores it without validating. */
const NOTE = 'com.example.ditto.note'

/** JSON with object keys sorted, to compare values regardless of key order. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v)

const cidOf = async (record: unknown) => (await cidForLex(jsonToLex(record) as never)).toString()

/** Creates the record, checks its CID is the one its content gives, and reads it back unchanged. */
async function roundTrip(t: Context, s: Session, collection: string, record: Record<string, unknown>, rkey?: string) {
  const auth = { bearer: s.accessJwt }
  const expected = await cidOf(record)
  const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection, record, ...(rkey ? { rkey } : {}) } }))
  t.check(created.body.cid === expected, `createRecord returned CID ${created.body.cid}, the record's content gives ${expected}.`)
  const key = created.body.uri.split('/').pop()
  const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection, rkey: key } }))
  t.check(got.body.cid === expected, `getRecord returned CID ${got.body.cid}, the record's content gives ${expected}.`)
  t.check(canonical(got.body.value) === canonical(record), `getRecord returned another value: ${canonical(got.body.value)}.`)
  return created
}

export default suite('grease.records', [
  happy('createRecord keeps fields with random names and values in an unknown collection', async (t) => {
    await t.subscribe()
    const s = await t.createAccount('greasenote')
    await roundTrip(t, s, NOTE, { $type: NOTE, ...t.random.fields(6, 3) })
  }),

  happy('createRecord keeps fields a known lexicon does not define', async (t) => {
    const s = await t.createAccount('greasepost')
    const record = { $type: POST, text: 'grease', createdAt: '2026-12-04T00:00:00.000Z', ...t.random.fields(4) }
    const created = await roundTrip(t, s, POST, record)
    // Unexpected fields are "at worst" warnings, so the post is still valid.
    t.check(created.body.validationStatus === 'valid', `validationStatus is ${created.body.validationStatus}.`)
  }),

  happy('createRecord accepts an unknown $type in an open union', async (t) => {
    const s = await t.createAccount('greaseunion')
    // app.bsky.feed.post's embed is a union without closed, so it is open to types added later.
    const embed = { $type: `com.example.ditto.grease${t.random.string(4, 'abcdefghij')}`, ...t.random.fields(3) }
    const record = { $type: POST, text: 'grease', createdAt: '2026-12-04T00:00:00.000Z', embed }
    const created = await roundTrip(t, s, POST, record)
    t.check(created.body.validationStatus === 'valid', `validationStatus is ${created.body.validationStatus}.`)
  }),

  happy('putRecord, applyWrites and listRecords take random record keys', async (t) => {
    const s = await t.createAccount('greaserkey')
    const auth = { bearer: s.accessJwt }
    const keys = new Set<string>()
    while (keys.size < 6) keys.add(t.random.rkey())
    const [first, ...rest] = [...keys]
    const record = { $type: NOTE, ...t.random.fields(2) }
    t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord', auth, body: { repo: s.did, collection: NOTE, rkey: first, record } }))
    t.ok(
      await t.procedure('com.atproto.repo.applyWrites', {
        label: 'applyWrites',
        auth,
        body: { repo: s.did, writes: rest.map((rkey) => ({ $type: 'com.atproto.repo.applyWrites#create', collection: NOTE, rkey, value: { $type: NOTE, ...t.random.fields(2) } })) },
      }),
    )
    for (const rkey of keys) t.ok(await t.query('com.atproto.repo.getRecord', { label: 'getRecord', query: { repo: s.did, collection: NOTE, rkey } }))
    const listed = t.ok(await t.query('com.atproto.repo.listRecords', { query: { repo: s.did, collection: NOTE, limit: 100 } }))
    const got = new Set((listed.body.records as { uri: string }[]).map((r) => r.uri.split('/').pop()))
    for (const rkey of keys) t.check(got.has(rkey), `listRecords left out the record at ${rkey}.`)
  }),
])
