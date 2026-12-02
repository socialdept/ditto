import { happy, sad, suite, type Context } from '../../src/scenario.ts'

// Managing permissioned spaces (com.atproto.space.*, memberspace.*, the 0.4.600 beta): only the account a space
// lives under, its authority, creates, reads, changes and deletes it, and sets its policy and members.

const SPACE_TYPE = 'com.example.ditto.group'
const OTHER_TYPE = 'com.example.ditto.otherGroup'
const MEMBERSPACE = 'com.atproto.memberspace.policy'
const MANAGEDSPACE = 'com.atproto.managedspace.policy'
const PERSONALSPACE = 'com.atproto.personalspace.policy'
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

type Session = { did: string; accessJwt: string }
const auth = (s: Session) => ({ bearer: s.accessJwt })
const memberPolicy = (opts: Record<string, unknown> = {}) => ({ $type: MEMBERSPACE, ...opts })
/** The memberspace policy as the reference stores it, with every default filled in. */
const memberDefaults = (opts: Record<string, unknown> = {}) => ({ $type: MEMBERSPACE, publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false, ...opts })
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v

async function createSpace(t: Context, authority: Session, opts: { policy?: unknown; skey?: string; spaceType?: string; label?: string } = {}): Promise<string> {
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', {
    label: opts.label ?? 'createSpace',
    auth: auth(authority),
    body: { spaceType: opts.spaceType ?? SPACE_TYPE, policy: opts.policy ?? memberPolicy(), ...(opts.skey ? { skey: opts.skey } : {}) },
  }))
  t.check(typeof res.body?.space === 'string', 'createSpace returned no space.')
  return res.body.space as string
}

const getSpace = (t: Context, s: Session, space: string, label = 'getSpace') => t.query('com.atproto.space.getSpace', { label, auth: auth(s), query: { space } })
const updateSpace = (t: Context, s: Session, space: string, policy: unknown, label = 'updateSpace') =>
  t.procedure('com.atproto.space.updateSpace', { label, auth: auth(s), body: { space, policy } })
const deleteSpace = (t: Context, s: Session, space: string, label = 'deleteSpace') => t.procedure('com.atproto.space.deleteSpace', { label, auth: auth(s), body: { space } })
const listSpaces = (t: Context, s: Session, query: Record<string, string> = {}, label = 'listSpaces') => t.query('com.atproto.space.listSpaces', { label, auth: auth(s), query })
const listMembers = (t: Context, s: Session, space: string, label = 'listMembers') => t.query('com.atproto.memberspace.listMembers', { label, auth: auth(s), query: { space } })
const putMembers = (t: Context, s: Session, space: string, members: { did: string; read: boolean; write: boolean }[], label = 'putMembers') =>
  t.procedure('com.atproto.memberspace.putMembers', { label, auth: auth(s), body: { space, members } })
const removeMembers = (t: Context, s: Session, space: string, dids: string[], label = 'removeMembers') =>
  t.procedure('com.atproto.memberspace.removeMembers', { label, auth: auth(s), body: { space, dids } })

const spacesOf = (body: { spaces?: { space: string }[] }) => (body.spaces ?? []).map((s) => s.space)
const byDid = <T extends { did: string }>(members: T[]) => [...members].sort((a, b) => a.did.localeCompare(b.did))

export default suite('space.manage', [
  happy('createSpace makes a space under the caller\'s DID, keyed by a TID, and listSpaces lists it', async (t) => {
    const authority = await t.createAccount('spmcreate')
    const space = await createSpace(t, authority)
    const [, did, type, skey] = /^at:space\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(space) ?? []
    t.check(did === authority.did, `The space is under ${did}, not the caller.`)
    t.check(type === SPACE_TYPE, `The space type is ${type}.`)
    t.check(TID.test(skey ?? ''), `The space key ${skey} is not a TID.`)
    t.check(spacesOf(t.ok(await listSpaces(t, authority)).body).includes(space), 'listSpaces does not list the new space.')
  }),

  sad('createSpace refuses a space key already in use', async (t) => {
    const authority = await t.createAccount('spmdup')
    const skey = '3dittodupe222'
    await createSpace(t, authority, { skey })
    t.fails(await t.procedure('com.atproto.space.createSpace', { label: 'createSpace again', auth: auth(authority), body: { spaceType: SPACE_TYPE, policy: memberPolicy(), skey } }), 400, 'SpaceAlreadyExists')
  }),

  happy('listSpaces filters by spaceType', async (t) => {
    const authority = await t.createAccount('spmfilter')
    const space = await createSpace(t, authority)
    const other = await createSpace(t, authority, { spaceType: OTHER_TYPE, label: 'createSpace of another type' })
    const listed = spacesOf(t.ok(await listSpaces(t, authority, { spaceType: SPACE_TYPE }, 'listSpaces of one type')).body)
    t.check(listed.includes(space) && !listed.includes(other), `listSpaces of ${SPACE_TYPE} lists ${JSON.stringify(listed)}.`)
    const others = spacesOf(t.ok(await listSpaces(t, authority, { spaceType: OTHER_TYPE }, 'listSpaces of the other type')).body)
    t.check(same(others, [other]), `listSpaces of ${OTHER_TYPE} lists ${JSON.stringify(others)}.`)
  }),

  sad('an account other than the authority cannot read, change or delete a space or its members', async (t) => {
    const authority = await t.createAccount('spmauth')
    const other = await t.createAccount('spmother')
    const space = await createSpace(t, authority)
    t.fails(await getSpace(t, other, space), 400, 'NotAuthorized')
    t.fails(await updateSpace(t, other, space, memberPolicy({ publicRead: true })), 400, 'NotAuthorized')
    t.fails(await deleteSpace(t, other, space), 400, 'NotAuthorized')
    t.fails(await listMembers(t, other, space), 400, 'NotAuthorized')
    t.fails(await putMembers(t, other, space, [{ did: other.did, read: true, write: true }]), 400, 'NotAuthorized')
    t.fails(await removeMembers(t, other, space, [other.did]), 400, 'NotAuthorized')
  }),

  happy('getSpace returns the policy with its defaults filled in', async (t) => {
    const authority = await t.createAccount('spmpolicy')
    const managingApp = 'did:web:example.com#forum'
    const managed = await createSpace(t, authority, { policy: { $type: MANAGEDSPACE, managingApp }, label: 'createSpace managed by an app' })
    const managedPolicy = t.ok(await getSpace(t, authority, managed, 'getSpace of the managed space')).body?.policy
    t.check(same(managedPolicy, { $type: MANAGEDSPACE, managingApp, publishPolicy: false }), `The managed space's policy is ${JSON.stringify(managedPolicy)}.`)
    const member = await createSpace(t, authority, { label: 'createSpace with members' })
    const res = t.ok(await getSpace(t, authority, member, 'getSpace of the member space'))
    t.check(res.body?.space === member, 'getSpace returned another space.')
    t.check(same(res.body?.policy, memberDefaults()), `The member space's policy is ${JSON.stringify(res.body?.policy)}.`)
  }),

  happy('updateSpace replaces the whole policy and keeps the members', async (t) => {
    const authority = await t.createAccount('spmupd')
    const member = await t.createAccount('spmupdm')
    const space = await createSpace(t, authority, { policy: memberPolicy({ publicRead: true, allowedApps: ['https://app.example.com/client-metadata.json'], publishMembers: true }) })
    t.ok(await putMembers(t, authority, space, [{ did: member.did, read: true, write: true }]))
    t.ok(await updateSpace(t, authority, space, memberPolicy({ publicWrite: true })))
    const policy = t.ok(await getSpace(t, authority, space)).body?.policy
    t.check(same(policy, memberDefaults({ publicWrite: true })), `The policy after updateSpace is ${JSON.stringify(policy)}.`)
    const members = t.ok(await listMembers(t, authority, space)).body?.members
    t.check(same(members, [{ did: member.did, read: true, write: true }]), `listMembers lists ${JSON.stringify(members)}.`)
  }),

  sad('updateSpace refuses a policy type it does not know', async (t) => {
    const authority = await t.createAccount('spmunk')
    const space = await createSpace(t, authority)
    t.fails(await updateSpace(t, authority, space, { $type: 'com.example.ditto.policy' }), 400, 'UnsupportedPolicy')
  }),

  sad('a managingApp that is not a did#serviceId reference is refused', async (t) => {
    const authority = await t.createAccount('spmapp')
    const space = await createSpace(t, authority)
    t.fails(await updateSpace(t, authority, space, { $type: MANAGEDSPACE, managingApp: 'did:web:example.com' }), 400, 'InvalidRequest')
  }),

  happy('putMembers and removeMembers add, change and remove members', async (t) => {
    const authority = await t.createAccount('spmmem')
    const a = await t.createAccount('spmmema')
    const b = await t.createAccount('spmmemb')
    const space = await createSpace(t, authority)
    t.ok(await putMembers(t, authority, space, [{ did: a.did, read: true, write: true }, { did: b.did, read: true, write: false }]))
    let members = t.ok(await listMembers(t, authority, space)).body?.members
    t.check(same(byDid(members ?? []), byDid([{ did: a.did, read: true, write: true }, { did: b.did, read: true, write: false }])), `listMembers lists ${JSON.stringify(members)}.`)
    t.ok(await putMembers(t, authority, space, [{ did: b.did, read: false, write: true }], 'putMembers to change access'))
    t.ok(await removeMembers(t, authority, space, [a.did]))
    members = t.ok(await listMembers(t, authority, space, 'listMembers after the changes')).body?.members
    t.check(same(members, [{ did: b.did, read: false, write: true }]), `listMembers lists ${JSON.stringify(members)} after the changes.`)
  }),

  happy('putMembers with a member listed twice keeps the last entry', async (t) => {
    const authority = await t.createAccount('spmtw')
    const b = await t.createAccount('spmtwb')
    const space = await createSpace(t, authority, { policy: memberPolicy({ publishMembers: true }) })
    t.ok(await putMembers(t, authority, space, [{ did: b.did, read: true, write: true }, { did: b.did, read: true, write: false }]))
    const members = t.ok(await listMembers(t, authority, space)).body?.members
    t.check(same(members, [{ did: b.did, read: true, write: false }]), `listMembers lists ${JSON.stringify(members)}.`)
  }),

  sad('member methods are refused on a space under another policy', async (t) => {
    const authority = await t.createAccount('spmpers')
    const b = await t.createAccount('spmpersb')
    const space = await createSpace(t, authority, { policy: { $type: PERSONALSPACE }, label: 'createSpace with the personal policy' })
    t.fails(await putMembers(t, authority, space, [{ did: b.did, read: true, write: true }]), 400, 'PolicyMismatch')
    t.fails(await removeMembers(t, authority, space, [b.did]), 400, 'PolicyMismatch')
    t.fails(await listMembers(t, authority, space), 400, 'PolicyMismatch')
  }),

  happy('deleteSpace can be repeated, and leaves members\' records in place', async (t) => {
    const authority = await t.createAccount('spmdel')
    const member = await t.createAccount('spmdelm')
    const space = await createSpace(t, authority)
    t.ok(await putMembers(t, authority, space, [{ did: member.did, read: true, write: true }]))
    t.ok(await t.procedure('com.atproto.space.createRecord', { label: 'createRecord by the member', auth: auth(member), body: { space, repo: member.did, collection: 'com.example.ditto.note', rkey: 'kept', record: { $type: 'com.example.ditto.note', text: 'member write' } } }))
    t.ok(await deleteSpace(t, authority, space))
    t.ok(await deleteSpace(t, authority, space, 'deleteSpace again'))
    const records = t.ok(await t.query('com.atproto.space.listRecords', { label: 'listRecords by the member', auth: auth(member), query: { space, repo: member.did } })).body?.records ?? []
    t.check(records.length === 1 && records[0].value?.text === 'member write', 'deleteSpace removed the member\'s record.')
  }),

  sad('deleteSpace of a space that was never created is SpaceNotFound', async (t) => {
    const authority = await t.createAccount('spmnone')
    t.fails(await deleteSpace(t, authority, `at:space/${authority.did}/${SPACE_TYPE}/3dittonone222`), 400, 'SpaceNotFound')
  }),

  happy('a deleted space created again starts from scratch', async (t) => {
    const authority = await t.createAccount('spmag')
    const member = await t.createAccount('spmagm')
    const skey = '3dittoagain22'
    const space = await createSpace(t, authority, { skey, policy: memberPolicy({ publicRead: true, publicWrite: true }) })
    t.ok(await putMembers(t, authority, space, [{ did: member.did, read: true, write: true }]))
    t.ok(await deleteSpace(t, authority, space))
    t.check((await createSpace(t, authority, { skey, label: 'createSpace again' })) === space, 'createSpace again gave another space ref.')
    const policy = t.ok(await getSpace(t, authority, space)).body?.policy
    t.check(same(policy, memberDefaults()), `The policy after creating it again is ${JSON.stringify(policy)}.`)
    const members = t.ok(await listMembers(t, authority, space)).body?.members
    t.check(same(members, []), `listMembers lists ${JSON.stringify(members)} after creating it again.`)
  }),
])
