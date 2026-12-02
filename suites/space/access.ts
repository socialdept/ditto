import { P256Keypair } from '@atproto/crypto'
import { spaceHostAud } from '@atproto/space'
import { ClientApp } from '../../src/client-app.ts'
import { happy, sad, suite, type Context, type Stub } from '../../src/scenario.ts'

// Who gets a space credential (com.atproto.space.authorizeSpaceSync, the 0.4.600 beta). A member asks their own PDS
// for a delegation token, then the space's PDS decides by the policy: memberspace by its member list and public
// flags, personalspace for the authority only, managedspace by asking the managing app's checkAccess.

const SPACE_TYPE = 'com.example.ditto.group'
const CHECK_ACCESS = 'com.atproto.managedspace.checkAccess'

type Session = { did: string; accessJwt: string }
const auth = (s: Session) => ({ bearer: s.accessJwt })
const needs = { needs: ['stubs' as const] }

/** The claims of a JWT, without checking its signature. */
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>

async function createSpace(t: Context, authority: Session, policy: unknown, label = 'createSpace'): Promise<string> {
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', { label, auth: auth(authority), body: { spaceType: SPACE_TYPE, policy } }))
  return res.body.space as string
}

/** The audience a client attestation names: the space host, which is the authority's PDS service. */
const hostAud = (did: string) => spaceHostAud(did as `did:${string}:${string}`)

const memberspace = (opts: Record<string, unknown> = {}) => ({ $type: 'com.atproto.memberspace.policy', ...opts })

/**
 * Asks the space's PDS for a credential: with `as`, using a delegation token from that account's own PDS, and
 * without it, tokenless, as for a public space.
 */
async function authorize(t: Context, space: string, as?: Session, extra: Record<string, unknown> = {}, label = 'authorizeSpaceSync') {
  let delegationToken: string | undefined
  if (as) delegationToken = t.ok(await t.query('com.atproto.space.getDelegationToken', { label: 'getDelegationToken', auth: auth(as), query: { space } })).body?.token
  const credentialKey = (await P256Keypair.create()).did()
  return t.procedure('com.atproto.space.authorizeSpaceSync', { label, body: { space, credentialKey, ...(delegationToken ? { delegationToken } : {}), ...extra } })
}

function granted(t: Context, res: Awaited<ReturnType<typeof authorize>>) {
  t.ok(res)
  t.check(typeof res.body?.credential === 'string' && res.body.credential.length > 0, 'authorizeSpaceSync returned no credential.')
}

/** A stub managing app answering checkAccess, and a managed space that names it. */
async function managed(t: Context, authority: Session, answer: { status?: number; body: unknown }) {
  const app = await t.stub({ atproto_forum: { type: 'DittoForum', endpoint: '{url}' } })
  await app.respond(CHECK_ACCESS, answer)
  const space = await createSpace(t, authority, { $type: 'com.atproto.managedspace.policy', managingApp: `${app.did}#atproto_forum` }, 'createSpace managed by the stub')
  return { app, space }
}

const questions = async (app: Stub) => (await app.calls(CHECK_ACCESS)).map((c) => c.query)

export default suite('space.access', [
  happy('the authority always gets a credential, whatever the policy', async (t) => {
    const authority = await t.createAccount('spaauth')
    const personal = await createSpace(t, authority, { $type: 'com.atproto.personalspace.policy' }, 'createSpace personal')
    granted(t, await authorize(t, personal, authority, {}, 'authorizeSpaceSync for the personal space'))
    const managedSpace = await createSpace(t, authority, { $type: 'com.atproto.managedspace.policy', managingApp: 'did:web:unreachable.invalid#forum' }, 'createSpace managed by an unreachable app')
    granted(t, await authorize(t, managedSpace, authority, {}, 'authorizeSpaceSync for the managed space'))
  }),

  happy('a public memberspace gives anyone a credential, with or without a delegation token', async (t) => {
    const authority = await t.createAccount('spapub')
    const other = await t.createAccount('spapubo')
    const space = await createSpace(t, authority, memberspace({ publicRead: true }))
    granted(t, await authorize(t, space, other, {}, 'authorizeSpaceSync for a non-member'))
    granted(t, await authorize(t, space, undefined, {}, 'authorizeSpaceSync without a token'))
  }),

  happy('a member with read access gets a credential', async (t) => {
    const authority = await t.createAccount('spamem')
    const member = await t.createAccount('spamemm')
    const space = await createSpace(t, authority, memberspace())
    t.ok(await t.procedure('com.atproto.memberspace.putMembers', { auth: auth(authority), body: { space, members: [{ did: member.did, read: true, write: false }] } }))
    granted(t, await authorize(t, space, member))
  }),

  sad('a private memberspace is SpaceNotFound to a non-member and to a request without a token', async (t) => {
    const authority = await t.createAccount('spapriv')
    const other = await t.createAccount('spaprivo')
    const space = await createSpace(t, authority, memberspace())
    t.fails(await authorize(t, space, other, {}, 'authorizeSpaceSync for a non-member'), 400, 'SpaceNotFound')
    t.fails(await authorize(t, space, undefined, {}, 'authorizeSpaceSync without a token'), 400, 'SpaceNotFound')
  }),

  sad('a member without read access is told SpaceNotFound', async (t) => {
    const authority = await t.createAccount('spanoread')
    const member = await t.createAccount('spanoreadm')
    const space = await createSpace(t, authority, memberspace())
    t.ok(await t.procedure('com.atproto.memberspace.putMembers', { auth: auth(authority), body: { space, members: [{ did: member.did, read: false, write: true }] } }))
    t.fails(await authorize(t, space, member), 400, 'SpaceNotFound')
  }),

  sad('a private memberspace with an app allow-list is SpaceNotFound before the app is checked', async (t) => {
    const authority = await t.createAccount('spahide')
    const other = await t.createAccount('spahideo')
    const space = await createSpace(t, authority, memberspace({ allowedApps: ['https://other.example.com/client-metadata.json'] }))
    t.fails(await authorize(t, space, other, {}, 'authorizeSpaceSync for a non-member'), 400, 'SpaceNotFound')
    t.fails(await authorize(t, space, undefined, {}, 'authorizeSpaceSync without a token'), 400, 'SpaceNotFound')
  }),

  sad('a public memberspace with an app allow-list refuses a request with no client attestation', async (t) => {
    const authority = await t.createAccount('spaapps')
    const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: ['https://other.example.com/client-metadata.json'] }))
    t.fails(await authorize(t, space), 400, 'AppNotAuthorized')
  }),

  sad('a personalspace is SpaceNotFound to anyone but the authority', async (t) => {
    const authority = await t.createAccount('spapers')
    const other = await t.createAccount('spaperso')
    const space = await createSpace(t, authority, { $type: 'com.atproto.personalspace.policy' })
    t.fails(await authorize(t, space, other, {}, 'authorizeSpaceSync for another account'), 400, 'SpaceNotFound')
    t.fails(await authorize(t, space, undefined, {}, 'authorizeSpaceSync without a token'), 400, 'SpaceNotFound')
  }),

  happy(
    'an allow-listed app with a valid client attestation gets a credential, with or without a delegation token',
    async (t) => {
      const authority = await t.createAccount('spaatt')
      const other = await t.createAccount('spaatto')
      const app = await ClientApp.start(t)
      const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: [app.clientId] }))
      const aud = hostAud(authority.did)
      granted(t, await authorize(t, space, other, { clientAttestation: await app.attest(aud) }, 'authorizeSpaceSync with a token'))
      granted(t, await authorize(t, space, undefined, { clientAttestation: await app.attest(aud) }, 'authorizeSpaceSync without a token'))
    },
    needs,
  ),

  sad(
    'a client attestation not signed by the app\'s published key is refused',
    async (t) => {
      const authority = await t.createAccount('spaforge')
      const app = await ClientApp.start(t)
      const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: [app.clientId] }))
      t.fails(await authorize(t, space, undefined, { clientAttestation: await app.attest(hostAud(authority.did), { forged: true }) }), 400, 'InvalidClientAttestation')
    },
    needs,
  ),

  sad(
    'a client attestation addressed to another space host is refused',
    async (t) => {
      const authority = await t.createAccount('spaaud')
      const other = await t.createAccount('spaaudo')
      const app = await ClientApp.start(t)
      const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: [app.clientId] }))
      t.fails(await authorize(t, space, undefined, { clientAttestation: await app.attest(hostAud(other.did)) }), 400, 'InvalidClientAttestation')
    },
    needs,
  ),

  sad(
    'a client attestation is refused the second time it is used',
    async (t) => {
      const authority = await t.createAccount('spareplay')
      const app = await ClientApp.start(t)
      const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: [app.clientId] }))
      const attestation = await app.attest(hostAud(authority.did))
      granted(t, await authorize(t, space, undefined, { clientAttestation: attestation }, 'authorizeSpaceSync'))
      t.fails(await authorize(t, space, undefined, { clientAttestation: attestation }, 'authorizeSpaceSync with the same attestation'), 400, 'InvalidClientAttestation')
    },
    needs,
  ),

  sad(
    'an app that is not on the allow-list is refused',
    async (t) => {
      const authority = await t.createAccount('spanotlst')
      const listed = await ClientApp.start(t)
      const unlisted = await ClientApp.start(t)
      const space = await createSpace(t, authority, memberspace({ publicRead: true, allowedApps: [listed.clientId] }))
      t.fails(await authorize(t, space, undefined, { clientAttestation: await unlisted.attest(hostAud(authority.did)) }), 400, 'AppNotAuthorized')
    },
    needs,
  ),

  happy(
    'a managedspace tells the managing app which client is asking',
    async (t) => {
      const authority = await t.createAccount('spamgdcl')
      const other = await t.createAccount('spamgdclo')
      const client = await ClientApp.start(t)
      const { app, space } = await managed(t, authority, { body: { read: true, write: true } })
      granted(t, await authorize(t, space, other, { clientAttestation: await client.attest(hostAud(authority.did)) }))
      const asked = await questions(app)
      t.check(asked.length === 1 && asked[0]?.repo === other.did && asked[0]?.clientId === client.clientId, `The managing app was asked ${JSON.stringify(asked)}.`)
    },
    needs,
  ),

  happy(
    'a managedspace asks the managing app, with service auth from the authority',
    async (t) => {
      const authority = await t.createAccount('spamgd')
      const other = await t.createAccount('spamgdo')
      const { app, space } = await managed(t, authority, { body: { read: true, write: true } })
      granted(t, await authorize(t, space, other))
      const asked = await questions(app)
      t.check(asked.length === 1 && asked[0]?.space === space && asked[0]?.repo === other.did, `The managing app was asked ${JSON.stringify(asked)}.`)
      const [call] = await app.calls(CHECK_ACCESS)
      const [scheme, jwt] = (call?.headers.authorization ?? '').split(' ')
      t.check(scheme === 'Bearer' && jwt, 'checkAccess carries no service auth token.')
      const c = claims(jwt!)
      t.check(c.iss === authority.did, `The token's iss is ${c.iss}.`)
      t.check(c.aud === `${app.did}#atproto_forum`, `The token's aud is ${c.aud}.`)
      t.check(c.lxm === CHECK_ACCESS, `The token's lxm is ${c.lxm}.`)
    },
    needs,
  ),

  happy(
    'a managedspace asks the managing app about a request without a token, naming no repo',
    async (t) => {
      const authority = await t.createAccount('spamgdnt')
      const { app, space } = await managed(t, authority, { body: { read: true, write: true } })
      granted(t, await authorize(t, space))
      const asked = await questions(app)
      t.check(asked.length === 1 && asked[0]?.space === space && asked[0]?.repo === undefined, `The managing app was asked ${JSON.stringify(asked)}.`)
    },
    needs,
  ),

  sad(
    'a managedspace is SpaceNotFound to a user the managing app declines',
    async (t) => {
      const authority = await t.createAccount('spamgdno')
      const other = await t.createAccount('spamgdnoo')
      const { space } = await managed(t, authority, { body: { read: false, write: false } })
      t.fails(await authorize(t, space, other, {}, 'authorizeSpaceSync for a declined user'), 400, 'SpaceNotFound')
      t.fails(await authorize(t, space, undefined, {}, 'authorizeSpaceSync without a token'), 400, 'SpaceNotFound')
    },
    needs,
  ),

  sad(
    'a managedspace fails with UpstreamFailure when the managing app errors or cannot be resolved',
    async (t) => {
      const authority = await t.createAccount('spamgder')
      const other = await t.createAccount('spamgdero')
      const { space } = await managed(t, authority, { status: 500, body: { error: 'InternalError' } })
      t.fails(await authorize(t, space, other, {}, 'authorizeSpaceSync while the app fails'), 502, 'UpstreamFailure')
      const unresolvable = await createSpace(t, authority, { $type: 'com.atproto.managedspace.policy', managingApp: 'did:web:nonexistent.invalid#forum' }, 'createSpace managed by an unresolvable app')
      t.fails(await authorize(t, unresolvable, other, {}, 'authorizeSpaceSync with an unresolvable app'), 502, 'UpstreamFailure')
    },
    needs,
  ),
])
