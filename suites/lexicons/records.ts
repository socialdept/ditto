import { cidForLex } from '@atproto/lex-cbor'
import { jsonToLex } from '@atproto/lex-json'
import { happy, suite } from '../../src/scenario.ts'
import { RecordFiller, type LexiconDoc } from '../../src/full-record.ts'
import reference from './reference.json'

// One record of every type the reference PDS validates, with every field its lexicon defines filled in, optional ones
// included. Fields like a follow's via or a profile's pinnedPost refer to lexicons in other namespaces, such as
// com.atproto.repo.strongRef, so a PDS whose lexicon set misses one refuses records the reference stores. The lexicons
// are the reference's own, written to reference.json by scripts/reference-lexicons.ts.

const lexicons = reference.lexicons as unknown as Record<string, LexiconDoc>
const records = Object.values(lexicons)
  .filter((d) => d.defs.main?.type === 'record')
  .map((d) => d.id)
  .sort()

/** A 1x1 transparent PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

/** JSON with object keys sorted, to compare values regardless of key order. */
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v)

export default suite(
  'lexicons.records',
  records.map((nsid, i) =>
    happy(`createRecord validates a ${nsid} record with every field`, async (t) => {
      const s = await t.createAccount(`full${i}`)
      const auth = { bearer: s.accessJwt }
      const probe = new RecordFiller(lexicons, { did: s.did })
      let blob
      if (probe.usesBlobs(nsid)) {
        blob = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { label: 'uploadBlob', auth, bytes: { data: PNG, type: 'image/png' } })).body.blob
      }
      const filler = new RecordFiller(lexicons, { did: s.did, blob })
      const record = filler.record(nsid)
      const rkey = filler.rkey(nsid)
      const expected = (await cidForLex(jsonToLex(record as never))).toString()
      const created = t.ok(
        await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: nsid, record, validate: true, ...(rkey ? { rkey } : {}) } }),
      )
      t.check(created.body.validationStatus === 'valid', `validationStatus is ${created.body.validationStatus}.`)
      t.check(created.body.cid === expected, `createRecord returned CID ${created.body.cid}, the record's content gives ${expected}.`)
      const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: nsid, rkey: created.body.uri.split('/').pop() } }))
      t.check(canonical(got.body.value) === canonical(record), `getRecord returned another value: ${canonical(got.body.value)}.`)
    }),
  ),
)
