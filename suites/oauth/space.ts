// space: permissions, for permissioned spaces (com.atproto.space.*, the reference's beta). A grant names a space type,
// the space's authority (the account itself unless given), a space key, the collections it may write and the actions
// it may take, and which space management operations it allows. Reads need read, or read_self for the caller's own
// repo. transition:generic does not reach spaces. A call outside the grant answers 403.
//
// Each grant names its collections. A bare space:<type> takes them from the type's published declaration, which the
// server has to resolve, and an unresolvable one fails the sign-in.

import { happy, sad, suite, type Context } from '../../src/scenario.ts'
import { NOTE, granted } from '../../src/scope-session.ts'

const oauth = { needs: ['oauth' as const] }
const TYPE = 'com.example.ditto.group'
const OTHER = 'com.example.ditto.other'
const POLICY = { $type: 'com.atproto.memberspace.policy' }

type Granted = NonNullable<Awaited<ReturnType<typeof granted>>>

const record = (collection = NOTE) => ({ $type: collection, text: 'hello', createdAt: '2026-12-02T00:00:00.000Z' })

const createSpace = (g: Granted, label = 'createSpace') =>
  g.call('procedure', 'com.atproto.space.createSpace', label, { body: { spaceType: TYPE, policy: POLICY } })
const createRecord = (g: Granted, space: string, rkey: string, label: string, collection = NOTE) =>
  g.call('procedure', 'com.atproto.space.createRecord', label, { body: { space, repo: g.account.did, collection, rkey, record: record(collection) } })
const putRecord = (g: Granted, space: string, rkey: string, label: string) =>
  g.call('procedure', 'com.atproto.space.putRecord', label, { body: { space, repo: g.account.did, collection: NOTE, rkey, record: record() } })
const deleteRecord = (g: Granted, space: string, rkey: string, label: string) =>
  g.call('procedure', 'com.atproto.space.deleteRecord', label, { body: { space, repo: g.account.did, collection: NOTE, rkey } })
const getRecord = (g: Granted, space: string, rkey: string, label: string) =>
  g.call('query', 'com.atproto.space.getRecord', label, { query: { space, repo: g.account.did, collection: NOTE, rkey } })

/** A space made with the password session of a new account, for grants that do not allow creating one. */
async function spaceOf(t: Context, name: string) {
  const authority = await t.createAccount(name)
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', { label: 'createSpace with the password session', setup: true, auth: { bearer: authority.accessJwt }, body: { spaceType: TYPE, policy: POLICY } }))
  return { authority, space: res.body.space as string }
}

export default suite('oauth.space', [
  happy(
    'space: with a collection and manage=create makes a space and writes and reads that collection in it',
    async (t) => {
      const g = await granted(t, 'spfull', `atproto space:${TYPE}?collection=${NOTE}&manage=create`)
      if (!g) return t.check(false, `The server refused space:${TYPE}?collection=${NOTE}&manage=create.`)
      const made = t.ok(await createSpace(g))
      const space = made.body?.space as string
      t.ok(await createRecord(g, space, 'mine', 'createRecord'))
      t.ok(await putRecord(g, space, 'mine', 'putRecord over the record'))
      t.ok(await getRecord(g, space, 'mine', 'getRecord'))
      t.ok(await g.call('query', 'com.atproto.space.getDelegationToken', 'getDelegationToken', { query: { space } }))
      t.fails(await createRecord(g, space, 'other', 'createRecord in a collection the permission does not name', OTHER), 403)
      t.ok(await deleteRecord(g, space, 'mine', 'deleteRecord'))
      t.fails(await g.call('procedure', 'com.atproto.space.updateSpace', 'updateSpace without manage=update', { body: { space, policy: POLICY } }), 403)
      t.fails(await g.call('procedure', 'com.atproto.space.deleteSpace', 'deleteSpace without manage=delete', { body: { space } }), 403)
    },
    oauth,
  ),

  sad(
    'space: without manage cannot make a space',
    async (t) => {
      const g = await granted(t, 'spnomanage', `atproto space:${TYPE}?collection=${NOTE}`)
      if (!g) return t.check(false, `The server refused space:${TYPE}?collection=${NOTE}.`)
      t.fails(await createSpace(g, 'createSpace without manage=create'), 403)
    },
    oauth,
  ),

  happy(
    'space: with action=create creates but cannot update, delete or read',
    async (t) => {
      const g = await granted(t, 'spcreate', `atproto space:${TYPE}?collection=${NOTE}&action=create&manage=create`)
      if (!g) return t.check(false, `The server refused space:${TYPE} with action=create.`)
      const space = t.ok(await createSpace(g)).body?.space as string
      t.ok(await createRecord(g, space, 'mine', 'createRecord'))
      // putRecord asks for update when the record exists and create when it does not.
      t.fails(await putRecord(g, space, 'mine', 'putRecord over the record'), 403)
      t.ok(await putRecord(g, space, 'fresh', 'putRecord of a new record'))
      t.fails(await deleteRecord(g, space, 'mine', 'deleteRecord'), 403)
      t.fails(await getRecord(g, space, 'mine', 'getRecord'), 403)
      t.fails(await g.call('query', 'com.atproto.space.getDelegationToken', 'getDelegationToken', { query: { space } }), 403)
    },
    oauth,
  ),

  happy(
    'space: with action=read_self reads the caller\'s own records and lists its spaces',
    async (t) => {
      const g = await granted(t, 'spreadself', `atproto space:*?authority=*&action=read_self`)
      if (!g) return t.check(false, 'The server refused space:*?authority=*&action=read_self.')
      const space = t.ok(await t.procedure('com.atproto.space.createSpace', { label: 'createSpace with the password session', setup: true, auth: { bearer: g.account.accessJwt }, body: { spaceType: TYPE, policy: POLICY } })).body.space as string
      t.ok(await t.procedure('com.atproto.space.createRecord', { label: 'createRecord with the password session', setup: true, auth: { bearer: g.account.accessJwt }, body: { space, repo: g.account.did, collection: NOTE, rkey: 'mine', record: record() } }))
      t.ok(await getRecord(g, space, 'mine', 'getRecord of the caller\'s own record'))
      t.ok(await g.call('query', 'com.atproto.space.listSpaces', 'listSpaces'))
      t.fails(await createRecord(g, space, 'more', 'createRecord'), 403)
      // A delegation token reads other members' records, so it needs read.
      t.fails(await g.call('query', 'com.atproto.space.getDelegationToken', 'getDelegationToken', { query: { space } }), 403)
    },
    oauth,
  ),

  happy(
    'space: names the authority whose spaces it reaches',
    async (t) => {
      const { authority, space } = await spaceOf(t, 'spauth')
      const own = await granted(t, 'spauthself', `atproto space:${TYPE}?collection=${NOTE}`)
      if (!own) return t.check(false, `The server refused space:${TYPE}?collection=${NOTE}.`)
      t.fails(await createRecord(own, space, 'mine', 'createRecord in another account\'s space under the default authority'), 403)
      const named = await granted(t, 'spauthnamed', `atproto space:${TYPE}?authority=${authority.did}&collection=${NOTE}`)
      if (!named) return t.check(false, 'The server refused space: with the authority named.')
      t.ok(await createRecord(named, space, 'mine', 'createRecord in the named authority\'s space'))
      const any = await granted(t, 'spauthany', `atproto space:${TYPE}?authority=*&collection=${NOTE}`)
      if (!any) return t.check(false, 'The server refused space: with authority=*.')
      t.ok(await createRecord(any, space, 'mine', 'createRecord under authority=*'))
    },
    oauth,
  ),

  sad(
    'space: for another space key or type does not reach the space',
    async (t) => {
      const { authority, space } = await spaceOf(t, 'spkey')
      const key = await granted(t, 'spkeyother', `atproto space:${TYPE}?authority=${authority.did}&skey=other&collection=${NOTE}`)
      if (!key) return t.check(false, 'The server refused space: with skey=other.')
      t.fails(await createRecord(key, space, 'mine', 'createRecord under another space key'), 403)
      const type = await granted(t, 'spkeytype', `atproto space:com.example.ditto.club?authority=*&collection=${NOTE}`)
      if (!type) return t.check(false, 'The server refused space: for another type.')
      t.fails(await createRecord(type, space, 'mine', 'createRecord under another space type'), 403)
    },
    oauth,
  ),

  happy(
    'space: with every manage operation makes, updates and deletes a space',
    async (t) => {
      const g = await granted(t, 'spmanage', `atproto space:${TYPE}?collection=${OTHER}&manage=create&manage=update&manage=delete`)
      if (!g) return t.check(false, `The server refused space:${TYPE} with every manage operation.`)
      const space = t.ok(await createSpace(g)).body?.space as string
      t.fails(await createRecord(g, space, 'mine', 'createRecord in a collection the permission does not name'), 403)
      t.ok(await g.call('procedure', 'com.atproto.space.updateSpace', 'updateSpace', { body: { space, policy: POLICY } }))
      t.ok(await g.call('procedure', 'com.atproto.space.deleteSpace', 'deleteSpace', { body: { space } }))
    },
    oauth,
  ),

  sad(
    'transition:generic does not reach spaces',
    async (t) => {
      const { space } = await spaceOf(t, 'spgenericauth')
      const g = await granted(t, 'spgeneric', 'atproto transition:generic')
      if (!g) return t.check(false, 'The server refused transition:generic.')
      t.fails(await createSpace(g, 'createSpace'), 403)
      t.fails(await g.call('query', 'com.atproto.space.listSpaces', 'listSpaces'), 403)
      t.fails(await createRecord(g, space, 'mine', 'createRecord in a space'), 403)
    },
    oauth,
  ),

  sad(
    'space: with an action the spec does not have grants nothing',
    async (t) => {
      const g = await granted(t, 'spbadaction', `atproto space:${TYPE}?collection=${NOTE}&action=manage&manage=create`)
      if (!g) return
      t.fails(await createSpace(g, 'createSpace under an invalid space: permission'), 403)
    },
    oauth,
  ),
])
