import { happy, suite } from '../../src/scenario.ts'

// Calls carrying what the spec allows and the reference's own clients never send, with values from the run's seed. The
// lexicon spec (https://atproto.com/specs/lexicon) says unexpected fields in data that otherwise conforms "should be
// ignored", which covers query parameters and procedure bodies, since both are defined by lexicons. The handle spec
// (https://atproto.com/specs/handle) says handles are not case-sensitive.

const NOTE = 'com.example.ditto.note'

export default suite('grease.xrpc', [
  happy('queries ignore parameters their lexicon does not define', async (t) => {
    const s = await t.createAccount('greaseparams')
    const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { setup: true, auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: NOTE, record: { $type: NOTE, body: 'x' } } }))
    const extra = () => Object.fromEntries(Array.from({ length: 3 }, () => [t.random.fieldName(), t.random.string(t.random.int(1, 12), 'abcdefghijklmnopqrstuvwxyz0123456789')]))
    const rkey = created.body.uri.split('/').pop()
    t.ok(await t.query('com.atproto.repo.getRecord', { query: { repo: s.did, collection: NOTE, rkey, ...extra() } }))
    t.ok(await t.query('com.atproto.repo.describeRepo', { query: { repo: s.did, ...extra() } }))
    t.ok(await t.query('com.atproto.server.describeServer', { query: extra() }))
  }),

  happy('procedures ignore body fields their lexicon does not define', async (t) => {
    const s = await t.createAccount('greasebody')
    const auth = { bearer: s.accessJwt }
    const created = t.ok(await t.procedure('com.atproto.repo.createRecord', { auth, body: { repo: s.did, collection: NOTE, record: { $type: NOTE, body: 'x' }, ...t.random.fields(3) } }))
    const rkey = created.body.uri.split('/').pop()
    t.ok(await t.procedure('com.atproto.repo.deleteRecord', { auth, body: { repo: s.did, collection: NOTE, rkey, ...t.random.fields(2) } }))
    t.ok(await t.procedure('com.atproto.server.createSession', { body: { identifier: s.handle, password: s.password, ...t.random.fields(2) } }))
  }),

  happy('a handle in mixed case signs in and names the repo', async (t) => {
    const s = await t.createAccount('greasecase')
    const mixed = t.random.mixCase(s.handle)
    const session = t.ok(await t.procedure('com.atproto.server.createSession', { body: { identifier: mixed, password: s.password } }))
    t.check(session.body.did === s.did, 'Signed in as another DID.')
    // Only the lowercase handle should be stored or sent back.
    t.check(session.body.handle === s.handle, `createSession returned the handle ${session.body.handle}.`)
    const described = t.ok(await t.query('com.atproto.repo.describeRepo', { query: { repo: mixed } }))
    t.check(described.body.did === s.did, 'describeRepo described another repo.')
    t.check(described.body.handle === s.handle, `describeRepo returned the handle ${described.body.handle}.`)
    const resolved = t.ok(await t.query('com.atproto.identity.resolveHandle', { query: { handle: mixed } }))
    t.check(resolved.body.did === s.did, 'resolveHandle returned another DID.')
  }),
])
