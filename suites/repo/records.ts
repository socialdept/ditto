import { happy, sad, suite } from '../../src/scenario.ts'

const POST = 'app.bsky.feed.post'
/** A collection no lexicon defines, so the PDS stores it without validating. */
const NOTE = 'com.example.ditto.note'

const post = (text: string) => ({ $type: POST, text, createdAt: '2026-11-28T00:00:00.000Z' })
const note = (body: string) => ({ $type: NOTE, body })

export default suite('repo.records', [
  happy('createRecord stores a valid post and getRecord reads it back', async (t) => {
    const s = await t.createAccount('poster')
    const auth = { bearer: s.accessJwt }
    const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: POST, record: post('hello') } }))
    t.check(created.body.uri.startsWith(`at://${s.did}/${POST}/`), `Unexpected uri ${created.body.uri}.`)
    t.check(created.body.validationStatus === 'valid', `validationStatus is ${created.body.validationStatus}.`)
    const rkey = created.body.uri.split('/').pop()
    const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: POST, rkey } }))
    t.check(got.body.cid === created.body.cid, 'getRecord returned another CID.')
    t.check(got.body.value.text === 'hello', 'getRecord returned another value.')
  }),

  happy('getRecord accepts the handle as the repo', async (t) => {
    const s = await t.createAccount('byhandle')
    const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: POST, record: post('hi') } }))
    const rkey = created.body.uri.split('/').pop()
    t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.handle, collection: POST, rkey } }))
  }),

  happy('createRecord with an explicit rkey uses it', async (t) => {
    const s = await t.createAccount('rkey')
    const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'my-note', record: note('x') } }))
    t.check(res.body.uri.endsWith('/my-note'), `Unexpected uri ${res.body.uri}.`)
  }),

  happy('createRecord stores an unknown collection without validating it', async (t) => {
    const s = await t.createAccount('unknown')
    const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: note('free form') } }))
    t.check(res.body.validationStatus === 'unknown', `validationStatus is ${res.body.validationStatus}.`)
  }),

  happy('createRecord with validate false skips validation', async (t) => {
    const s = await t.createAccount('novalid')
    const res = t.ok(
      await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: POST, validate: false, record: { $type: POST, text: 'no createdAt' } } }),
    )
    t.check(res.body.validationStatus === undefined, `validationStatus is ${res.body.validationStatus}.`)
  }),

  happy('createRecord accepts every character a record key allows', async (t) => {
    const s = await t.createAccount('rkeychars')
    const auth = { bearer: s.accessJwt }
    for (const [label, rkey] of [
      ['punctuation', 'a-b_c.d:e~f'],
      ['letters and digits', 'AZaz09'],
      ['three dots', '...'],
      ['512 characters', 'k'.repeat(512)],
    ] as const) {
      const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `rkey with ${label}`, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(label) } }))
      t.check(res.body.uri.endsWith(`/${rkey}`), `Unexpected uri ${res.body.uri}.`)
    }
  }),

  happy('createRecord fills in a missing $type from the collection', async (t) => {
    const s = await t.createAccount('notype')
    const res = t.ok(
      await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: POST, record: { text: 'no type', createdAt: '2026-11-28T00:00:00.000Z' } } }),
    )
    t.check(res.body.validationStatus === 'valid', `validationStatus is ${res.body.validationStatus}.`)
    const rkey = res.body.uri.split('/').pop()
    const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: POST, rkey } }))
    t.check(got.body.value.$type === POST, `The stored $type is ${got.body.value.$type}.`)
  }),

  happy('createRecord validates a post with a link facet', async (t) => {
    const s = await t.createAccount('facet')
    const record = {
      ...post('see https://example.com'),
      facets: [{ index: { byteStart: 4, byteEnd: 23 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com' }] }],
    }
    const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: POST, record } }))
    t.check(res.body.validationStatus === 'valid', `validationStatus is ${res.body.validationStatus}.`)
  }),

  happy('putRecord creates and then replaces a record', async (t) => {
    const s = await t.createAccount('putter')
    const auth = { bearer: s.accessJwt }
    const profile = { $type: 'app.bsky.actor.profile', displayName: 'First' }
    const first = t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord creates', auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: profile } }))
    const second = t.ok(
      await t.procedure('com.atproto.repo.putRecord', { label: 'putRecord replaces', auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { ...profile, displayName: 'Second' } } }),
    )
    t.check(first.body.cid !== second.body.cid, 'The CID did not change.')
    const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self' } }))
    t.check(got.body.value.displayName === 'Second', 'getRecord returned the old value.')
  }),

  happy('deleteRecord removes a record', async (t) => {
    const s = await t.createAccount('deleter')
    const auth = { bearer: s.accessJwt }
    const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'gone', record: note('x') } }))
    t.ok(await t.procedure('com.atproto.repo.deleteRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'gone' } }))
    t.fails(await t.query('com.atproto.repo.getRecord', { label: 'getRecord after delete', query: { repo: s.did, collection: NOTE, rkey: 'gone' } }), 400, 'RecordNotFound')
    t.check(created.body.cid, 'createRecord returned no CID.')
  }),

  happy('deleteRecord of a record that does not exist succeeds', async (t) => {
    const s = await t.createAccount('delnone')
    t.ok(await t.procedure('com.atproto.repo.deleteRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'never' } }))
  }),

  happy('listRecords pages through a collection in both directions', async (t) => {
    const s = await t.createAccount('lister')
    const auth = { bearer: s.accessJwt }
    for (const rkey of ['a1', 'a2', 'a3', 'a4', 'a5']) {
      t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `create ${rkey}`, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(rkey) } }))
    }
    const page1 = t.ok(await t.query('com.atproto.repo.listRecords', { label: 'listRecords page 1', query: { repo: s.did, collection: NOTE, limit: 2 } }))
    t.check(page1.body.records.length === 2 && page1.body.cursor, 'The first page is not 2 records with a cursor.')
    const page2 = t.ok(await t.query('com.atproto.repo.listRecords', { label: 'listRecords page 2', query: { repo: s.did, collection: NOTE, limit: 2, cursor: page1.body.cursor } }))
    t.check(page2.body.records.length === 2, 'The second page is not 2 records.')
    const reversed = t.ok(await t.query('com.atproto.repo.listRecords', { label: 'listRecords reverse', query: { repo: s.did, collection: NOTE, reverse: true } }))
    t.check(reversed.body.records[0].uri.endsWith('/a1'), `reverse starts at ${reversed.body.records[0]?.uri}.`)
  }),

  happy('listRecords of an empty collection returns no records', async (t) => {
    const s = await t.createAccount('empty')
    const res = t.ok(await t.query('com.atproto.repo.listRecords', { query: { repo: s.did, collection: NOTE } }))
    t.check(res.body.records.length === 0, 'Records came back for an empty collection.')
  }),

  happy('describeRepo lists the collections', async (t) => {
    const s = await t.createAccount('describe')
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: note('x') } }))
    const res = t.ok(await t.query('com.atproto.repo.describeRepo', { query: { repo: s.did }, ignore: ['didDoc'] }))
    t.check(res.body.collections.includes(NOTE), `Collections are ${res.body.collections}.`)
    t.check(res.body.handleIsCorrect === true, 'handleIsCorrect is not true.')
  }),

  sad('createRecord refuses a post that fails its lexicon', async (t) => {
    const s = await t.createAccount('invalid')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: POST, record: { $type: POST, text: 42 } } }), 400)
  }),

  sad('createRecord refuses a profile at a key other than self', async (t) => {
    const s = await t.createAccount('profkey')
    const record = { $type: 'app.bsky.actor.profile', displayName: 'Other' }
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'other', record } }), 400)
  }),

  sad('putRecord refuses a record that fails its lexicon', async (t) => {
    const s = await t.createAccount('putinvalid')
    const record = { $type: 'app.bsky.actor.profile', displayName: 42 }
    t.fails(await t.procedure('com.atproto.repo.putRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record } }), 400)
  }),

  sad('createRecord with validate true refuses an unknown collection', async (t) => {
    const s = await t.createAccount('strict')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, validate: true, record: note('x') } }), 400)
  }),

  sad('createRecord refuses a $type that is not the collection', async (t) => {
    const s = await t.createAccount('mistype')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { $type: 'com.example.ditto.other', body: 'x' } } }), 400)
  }),

  sad('createRecord refuses an rkey that is taken', async (t) => {
    const s = await t.createAccount('dupe')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, rkey: 'once', record: note('x') } }))
    t.fails(await t.procedure('com.atproto.repo.createRecord', { label: 'createRecord again', auth, body: { repo: s.did, collection: NOTE, rkey: 'once', record: note('y') } }), 400)
    t.check((await t.query('com.atproto.repo.getRecord', { label: 'getRecord keeps the first', query: { repo: s.did, collection: NOTE, rkey: 'once' } })).body?.value?.body === 'x', 'The first record was replaced.')
  }),

  sad('createRecord refuses an invalid rkey', async (t) => {
    const s = await t.createAccount('badrkey')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'has space', record: note('x') } }), 400)
  }),

  sad('createRecord refuses record keys outside the allowed syntax', async (t) => {
    const s = await t.createAccount('rkeybad')
    const auth = { bearer: s.accessJwt }
    for (const [label, rkey] of [
      ['a single dot', '.'],
      ['two dots', '..'],
      ['513 characters', 'k'.repeat(513)],
      ['a slash', 'a/b'],
      ['a hash', 'a#b'],
      ['a percent sign', 'a%20b'],
      ['a letter outside ASCII', 'caf\u00e9'],
    ] as const) {
      t.fails(await t.procedure('com.atproto.repo.createRecord', { label: `rkey with ${label}`, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(label) } }), 400)
    }
  }),

  happy('createRecord accepts record keys at the edges of the allowed syntax', async (t) => {
    // Record key spec: 1 to 512 characters from A-Za-z0-9 and .-_:~, other than "." and "..".
    const s = await t.createAccount('rkeyedge')
    const auth = { bearer: s.accessJwt }
    for (const [label, rkey] of [
      ['512 characters', 'k'.repeat(512)],
      ['every allowed punctuation mark', 'a.b-c_d:e~f'],
      ['three dots', '...'],
      ['a DID', 'did:plc:ditto'],
      ['one character', 'x'],
    ] as const) {
      const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { label: `rkey with ${label}`, auth, body: { repo: s.did, collection: NOTE, rkey, record: note(label) } }))
      t.check(res.body.uri === `at://${s.did}/${NOTE}/${rkey}`, `The rkey with ${label} came back as ${res.body.uri}.`)
      const got = t.ok(await t.query('com.atproto.repo.getRecord', { label: `getRecord of the rkey with ${label}`, query: { repo: s.did, collection: NOTE, rkey } }))
      t.check(got.body.value?.body === label, `getRecord of the rkey with ${label} gave another value.`)
    }
  }),

  sad('createRecord refuses a float', async (t) => {
    // Data model spec: floats are not allowed in atproto, in a record of any collection.
    const s = await t.createAccount('float')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { ...note('float'), ratio: 1.5 } } }), 400)
  }),

  happy('createRecord keeps $bytes and $link values as written', async (t) => {
    // Data model spec: bytes are a $bytes object (base64, no padding) and CID links a $link object, in JSON.
    const s = await t.createAccount('typed')
    const link = 'bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a'
    const record = { ...note('typed'), data: { $bytes: 'ZGl0dG8' }, ref: { $link: link }, nested: [{ deep: { $bytes: 'AQID' } }] }
    const res = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, rkey: 'typed', record } }))
    t.check(typeof res.body.cid === 'string', 'createRecord gave no CID.')
    const got = t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: NOTE, rkey: 'typed' } }))
    const v = got.body.value
    t.check(v?.data?.$bytes === 'ZGl0dG8' && v?.ref?.$link === link && v?.nested?.[0]?.deep?.$bytes === 'AQID', `getRecord gave ${JSON.stringify(v)}.`)
  }),

  sad('createRecord refuses a $bytes that is not base64', async (t) => {
    // Data model spec: $bytes holds base64. Keys starting with $ are reserved for the data model.
    const s = await t.createAccount('badbytes')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { ...note('bytes'), value: { $bytes: 'not base64!' } } } }), 400)
  }),

  sad('createRecord refuses a $link that is not a CID', async (t) => {
    // Data model spec: $link holds a CID. Keys starting with $ are reserved for the data model.
    const s = await t.createAccount('badlink')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { ...note('link'), value: { $link: 'not-a-cid' } } } }), 400)
  }),

  sad('createRecord refuses an invalid collection', async (t) => {
    const s = await t.createAccount('badnsid')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: 'not an nsid', record: { $type: 'not an nsid' } } }), 400)
  }),

  sad('createRecord refuses a call without a token', async (t) => {
    const s = await t.createAccount('noauth')
    t.fails(await t.procedure('com.atproto.repo.createRecord', { body: { repo: s.did, collection: NOTE, record: note('x') } }), 401)
  }),

  sad("createRecord refuses a write to another account's repo", async (t) => {
    const a = await t.createAccount('owner')
    const b = await t.createAccount('intruder')
    const res = await t.procedure('com.atproto.repo.createRecord', { auth: { bearer: b.accessJwt }, body: { repo: a.did, collection: NOTE, record: note('x') } })
    t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
  }),

  sad('getRecord of a missing record is RecordNotFound', async (t) => {
    const s = await t.createAccount('missing')
    t.fails(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: NOTE, rkey: 'nothing' } }), 400, 'RecordNotFound')
  }),

  sad('getRecord of an unknown repo fails', async (t) => {
    const res = await t.query('com.atproto.repo.getRecord', { query: { repo: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', collection: NOTE, rkey: 'x' } })
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),

  sad('listRecords refuses a limit above 100', async (t) => {
    const s = await t.createAccount('biglimit')
    t.fails(await t.query('com.atproto.repo.listRecords', { query: { repo: s.did, collection: NOTE, limit: 1000 } }), 400)
  }),

  sad('describeRepo of an unknown repo fails', async (t) => {
    const res = await t.query('com.atproto.repo.describeRepo', { query: { repo: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' } })
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),
])
