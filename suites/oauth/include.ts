// include: scopes (the Permission spec's permission sets). Each scenario publishes a permission-set lexicon under a
// namespace of its own: the record sits in a stub's repo, signed with its DID's key, and the run's DNS server answers
// `_lexicon.<authority>` with that DID, the way Lexicon resolution finds a schema. The account then signs in with
// `atproto include:<nsid>` and is held to what the set grants.
//
// The spec's rules checked here: a set grants only resources under its own NSID group or its children, wildcards in a
// set grant nothing, an rpc permission with inheritAud takes `aud` from the include: scope and is ignored without one,
// and a set that cannot be resolved fails the authorization request.

import { OAuth, REDIRECT_URI, clientId, random } from '../../src/oauth.ts'
import { happy, sad, suite, type Context } from '../../src/scenario.ts'

const needs = { needs: ['oauth' as const, 'stubs' as const, 'dns' as const] }
const SCHEMA = 'com.atproto.lexicon.schema'
const AUD = 'did:web:service.ditto.test#ditto_svc'
const OTHER_AUD = 'did:web:other.ditto.test#ditto_svc'
/** A collection outside every namespace the scenarios make. */
const OUTSIDE = 'com.example.ditto.note'

type Permission = Record<string, unknown>

/** A namespace no other scenario uses, such as com.example.ditto.pabcdefgh, and the domain its authority is at. */
function namespace() {
  const label = `p${random(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 9)
  return { group: `com.example.ditto.${label}`, authority: `${label}.ditto.example.com` }
}

/**
 * Publishes a permission set `<group>.authSet` with these permissions: a schema record in a stub's repo, and a
 * `_lexicon` TXT record naming the stub's DID. Without `dns`, the TXT record is left out.
 */
async function publish(t: Context, permissions: (group: string) => Permission[], opts: { dns?: boolean } = {}) {
  const { group, authority } = namespace()
  const nsid = `${group}.authSet`
  const host = await t.stub({ atproto_pds: { type: 'AtprotoPersonalDataServer', endpoint: '{url}' } })
  await host.putRecord(SCHEMA, nsid, {
    $type: SCHEMA,
    lexicon: 1,
    id: nsid,
    defs: { main: { type: 'permission-set', title: 'ditto test set', detail: 'Permissions for a ditto scenario.', permissions: permissions(group) } },
  })
  if (opts.dns !== false) await t.txt(`_lexicon.${authority}`, [`did=${host.did}`])
  return { group, nsid, host }
}

const repo = (...collection: string[]): Permission => ({ type: 'permission', resource: 'repo', collection })
const rpc = (lxm: string[], extra: Permission = {}): Permission => ({ type: 'permission', resource: 'rpc', lxm, ...extra })

/** Starts a sign-in with `atproto` and these scopes. The PAR call, its request_uri and what signing in gave back. */
async function request(t: Context, name: string, scopes: string) {
  const account = await t.createAccount(name)
  const client = await OAuth.start(t)
  const scope = `atproto ${scopes}`
  const id = clientId(scope)
  const { res, requestUri, verifier } = await client.par(account, { client_id: id, scope })
  return { account, client, id, res, requestUri, verifier }
}

/** Signs a new account in with `atproto` and these scopes, and gives the calls the token can make. */
async function granted(t: Context, name: string, scopes: string) {
  const { account, client, id, res, requestUri, verifier } = await request(t, name, scopes)
  t.ok(res)
  const back = await client.authorize(account, requestUri!, id)
  t.check(!!back.code, `Signing in with ${scopes} came back without a code${back.error ? `: ${back.error}` : ''}.`)
  const token = t.ok(await client.token({ client_id: id, grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI })).body.access_token as string
  const write = (collection: string, rkey: string, label: string) =>
    client.xrpc('procedure', 'com.atproto.repo.createRecord', token, { label, body: { repo: account.did, collection, rkey, record: { $type: collection, body: rkey } } })
  const serviceAuth = (aud: string, lxm: string, label: string) => client.xrpc('query', 'com.atproto.server.getServiceAuth', token, { label, query: { aud, lxm } })
  return { account, write, serviceAuth }
}

export default suite('oauth.include', [
  happy(
    'include: grants the repo permissions of a permission set resolved through DNS',
    async (t) => {
      const set = await publish(t, (group) => [repo(`${group}.note`)])
      const g = await granted(t, 'increpo', `include:${set.nsid}`)
      t.ok(await g.write(`${set.group}.note`, 'allowed', 'createRecord in the collection the set grants'))
      t.fails(await g.write(OUTSIDE, 'refused', 'createRecord in a collection the set does not grant'), 403)
      t.check((await set.host.calls('com.atproto.sync.getRecord')).length > 0, 'The PDS never fetched the permission set from the DID the _lexicon record names.')
    },
    needs,
  ),

  happy(
    "an rpc permission with inheritAud takes the include: scope's aud",
    async (t) => {
      const set = await publish(t, (group) => [rpc([`${group}.ping`], { inheritAud: true })])
      const g = await granted(t, 'incaud', `include:${set.nsid}?aud=${AUD.replace('#', '%23')}`)
      t.ok(await g.serviceAuth(AUD, `${set.group}.ping`, 'getServiceAuth for the audience include: names'))
      t.fails(await g.serviceAuth(OTHER_AUD, `${set.group}.ping`, 'getServiceAuth for another audience'), 403)
    },
    needs,
  ),

  sad(
    'an rpc permission with inheritAud grants nothing when include: names no aud',
    async (t) => {
      // The spec: with inheritAud and no aud on the include: scope, the permission is invalid and ignored. The repo
      // permission beside it shows the set itself was granted.
      const set = await publish(t, (group) => [repo(`${group}.note`), rpc([`${group}.ping`], { inheritAud: true })])
      const g = await granted(t, 'incnoaud', `include:${set.nsid}`)
      t.ok(await g.write(`${set.group}.note`, 'granted', 'createRecord in the collection the set grants'))
      t.fails(await g.serviceAuth(AUD, `${set.group}.ping`, 'getServiceAuth for the method with no audience'), 403)
    },
    needs,
  ),

  happy(
    "a permission set grants collections in its group's children",
    async (t) => {
      const set = await publish(t, (group) => [repo(`${group}.feed.item`)])
      const g = await granted(t, 'incchild', `include:${set.nsid}`)
      t.ok(await g.write(`${set.group}.feed.item`, 'child', 'createRecord in a child group the set grants'))
    },
    needs,
  ),

  sad(
    "a permission set cannot grant a collection outside its own group",
    async (t) => {
      // A sibling group and the parent group are both outside what the set's authority can grant.
      const sibling = namespace().group
      const set = await publish(t, (group) => [repo(`${group}.note`), repo(`${sibling}.note`), repo(OUTSIDE)])
      const g = await granted(t, 'incoutside', `include:${set.nsid}`)
      t.ok(await g.write(`${set.group}.note`, 'own', 'createRecord in the set\'s own group'))
      t.fails(await g.write(`${sibling}.note`, 'sibling', 'createRecord in a sibling group'), 403)
      t.fails(await g.write(OUTSIDE, 'parent', 'createRecord in the parent group'), 403)
    },
    needs,
  ),

  sad(
    'a wildcard collection in a permission set grants nothing',
    async (t) => {
      const set = await publish(t, (group) => [repo(`${group}.note`), repo('*')])
      const g = await granted(t, 'incwild', `include:${set.nsid}`)
      t.ok(await g.write(`${set.group}.note`, 'own', 'createRecord in the collection the set grants'))
      t.fails(await g.write(OUTSIDE, 'wild', 'createRecord in a collection only the wildcard covers'), 403)
    },
    needs,
  ),

  sad(
    'include: for a permission set with no _lexicon record fails the authorization request',
    async (t) => {
      // The record is published, but nothing points the NSID's authority at it, so the set cannot be resolved. A
      // server may refuse it at PAR, with invalid_scope as RFC 6749 section 4.1.2.1 names for an unknown scope, or
      // when the user signs in.
      const set = await publish(t, (group) => [repo(`${group}.note`)], { dns: false })
      const { account, client, id, res, requestUri } = await request(t, 'incmissing', `include:${set.nsid}`)
      if (res.status >= 400) {
        t.fails(res, 400, 'invalid_scope')
        return
      }
      const back = await client.authorize(account, requestUri!, id)
      t.check(!back.code, 'Signing in with a permission set that cannot be resolved gave a code.')
    },
    needs,
  ),
])
