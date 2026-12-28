// Spaces through OAuth sessions the way a browser app uses them: permission sets that carry space permissions, many
// calls sent at once with one DPoP key, a refresh while calls are in flight, and a second tab or worker sharing the
// session. Each scenario publishes its own permission sets (see src/permission-set.ts).
//
// The rules checked here come from the Permission spec and the reference's reading of it: in a permission set only a
// space permission's type has to sit under the set's group, its collections may live anywhere, `authority: self` means
// the signed-in account, and a grant without collections takes them from the space type's declaration, which has to
// resolve. Calls a session makes at once all succeed once the client has the server's nonce, and a refresh gives a
// token that works straight away.

import { OAuth, REDIRECT_URI, clientId, type Tokens } from '../../src/oauth.ts'
import { blob, publish, repo, rpc, space, type Permission } from '../../src/permission-set.ts'
import { happy, race, sad, suite, type Call, type Context } from '../../src/scenario.ts'
import { macRequest, SpaceCredential } from '../../src/space-credential.ts'
import { P256Keypair } from '@atproto/crypto'
import { COMMIT_MAC_PROFILE } from '@atproto/space'

const needs = { needs: ['oauth' as const, 'stubs' as const, 'dns' as const] }
const POLICY = { $type: 'com.atproto.memberspace.policy' }
/** A collection outside every namespace the scenarios make. */
const OUTSIDE = 'com.example.ditto.note'
const ALL = ['read', 'create', 'update', 'delete']

const record = (collection: string, text = 'hello') => ({ $type: collection, text, createdAt: '2026-12-02T00:00:00.000Z' })

/** A signed-in OAuth session, with its tokens, and calls that go out with whichever access token is current. */
type Session = Awaited<ReturnType<typeof signIn>>

/** Signs a new account in with `atproto` and these scopes. Fails the scenario when the server refuses. */
async function signIn(t: Context, name: string, scopes: string) {
  const account = await t.createAccount(name)
  const client = await OAuth.start(t)
  const scope = `atproto ${scopes}`
  const id = clientId(scope)
  const { requestUri, verifier } = await client.par(account, { client_id: id, scope }, { setup: true })
  t.check(!!requestUri, 'PAR gave no request_uri.')
  const back = await client.authorize(account, requestUri!, id)
  t.check(!!back.code, `Signing in came back without a code${back.error ? `: ${back.error}` : ''}.`)
  const res = t.ok(await client.token({ client_id: id, grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: REDIRECT_URI }, { label: 'token' }))
  const held = { tokens: res.body as Tokens }
  return {
    account,
    client,
    id,
    scope,
    get tokens() {
      return held.tokens
    },
    set tokens(next: Tokens) {
      held.tokens = next
    },
    call(kind: 'query' | 'procedure', nsid: string, label: string, opts: { body?: unknown; query?: Record<string, string>; quiet?: boolean; bytes?: { data: Uint8Array; type: string } } = {}, as = client, token = held.tokens.access_token) {
      return as.xrpc(kind, nsid, token, { label, ...opts })
    },
    refresh(label: string, as = client, opts: { quiet?: boolean; token?: string } = {}) {
      return as.token({ client_id: id, grant_type: 'refresh_token', refresh_token: opts.token ?? held.tokens.refresh_token! }, { label, quiet: opts.quiet })
    },
  }
}

/** Sends every call at once, then records them in label order, since the order they finish in changes between runs. */
async function burst(t: Context, calls: [string, (label: string) => Promise<Call>][]) {
  const results = await Promise.all(calls.map(([label, send]) => send(label)))
  const sorted = results.map((res, i) => ({ res, label: calls[i]![0] })).sort((a, b) => a.label.localeCompare(b.label))
  for (const { res } of sorted) t.keep(res)
  return sorted
}

const pad = (i: number) => String(i).padStart(2, '0')

const createSpace = (s: Session, spaceType: string, label: string, opts: { skey?: string; quiet?: boolean } = {}) =>
  s.call('procedure', 'com.atproto.space.createSpace', label, { quiet: opts.quiet, body: { spaceType, policy: POLICY, ...(opts.skey ? { skey: opts.skey } : {}) } })
const createRecord = (s: Session, ref: string, collection: string, rkey: string, label: string, quiet?: boolean) =>
  s.call('procedure', 'com.atproto.space.createRecord', label, { quiet, body: { space: ref, repo: s.account.did, collection, rkey, record: record(collection) } })
const getRecord = (s: Session, ref: string, collection: string, rkey: string, label: string, quiet?: boolean) =>
  s.call('query', 'com.atproto.space.getRecord', label, { quiet, query: { space: ref, repo: s.account.did, collection, rkey } })
const listRecords = (s: Session, ref: string, label: string, quiet?: boolean, token?: string, as?: OAuth) =>
  s.call('query', 'com.atproto.space.listRecords', label, { quiet, query: { space: ref, repo: s.account.did } }, as, token)
const applyWrites = (s: Session, ref: string, collection: string, rkeys: string[], label: string, quiet?: boolean) =>
  s.call('procedure', 'com.atproto.space.applyWrites', label, {
    quiet,
    body: { space: ref, repo: s.account.did, writes: rkeys.map((rkey) => ({ $type: 'com.atproto.space.applyWrites#create', collection, rkey, value: record(collection, rkey) })) },
  })

/** A space made by a new account with its password session, for grants that cannot make one. */
async function spaceOf(t: Context, name: string, spaceType: string) {
  const authority = await t.createAccount(name)
  const res = t.ok(await t.procedure('com.atproto.space.createSpace', { label: 'createSpace with the password session', setup: true, auth: { bearer: authority.accessJwt }, body: { spaceType, policy: POLICY } }))
  return res.body.space as string
}

/** A refused OAuth call that says the token itself is no good, as `invalid_token` in its challenge. */
const invalidToken = (res: Call) => res.status === 401 && /invalid_token/.test(res.headers['www-authenticate'] ?? '')

/**
 * What a browser client finds missing when it compares the token's scope with what it asked for, the way permission
 * set aware clients check it: a scope it asked for must be in the token, and an include: counts as granted when the
 * token holds the include: itself or any repo collection or rpc method of its set. Space permissions are left out of
 * that check, since the server rewrites them.
 */
function missingScopes(asked: string, granted: string, sets: Record<string, Permission[]>) {
  const have = new Set(granted.split(' ').filter(Boolean))
  const names = [...have].map((s) => s.split('?')[0]!)
  const missing: string[] = []
  for (const scope of asked.split(' ').filter(Boolean)) {
    if (have.has(scope)) continue
    if (scope.startsWith('include:')) {
      const nsid = scope.slice('include:'.length).split('?')[0]!
      if (names.includes(`include:${nsid}`)) continue
      const items = (sets[nsid] ?? []).flatMap((p) =>
        p.resource === 'rpc' ? (p.lxm as string[]).map((l) => `rpc:${l}`) : p.resource === 'repo' ? (p.collection as string[]).map((c) => `repo:${c}`) : [],
      )
      if (items.length === 0 || items.some((i) => names.includes(i))) continue
    }
    missing.push(scope)
  }
  return missing
}

export default suite('oauth.space-session', [
  happy(
    "a permission set's space permission with authority self and skey self allows that one space of the account's",
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.private`, { authority: 'self', skey: 'self', collection: [`${g}.private`], action: ALL, manage: ['create', 'update'] })])
      const s = await signIn(t, 'sssself', `include:${set.nsid}`)
      const type = `${set.group}.private`
      const made = t.ok(await createSpace(s, type, 'createSpace with skey self', { skey: 'self' }))
      const ref = made.body?.space as string
      t.check(!!ref?.endsWith(`/${type}/self`), `createSpace gave ${ref}.`)
      t.ok(await createRecord(s, ref, type, 'one', 'createRecord in the collection the permission names'))
      t.ok(await getRecord(s, ref, type, 'one', 'getRecord'))
      t.ok(await s.call('procedure', 'com.atproto.space.updateSpace', 'updateSpace', { body: { space: ref, policy: POLICY } }))
      t.fails(await createRecord(s, ref, OUTSIDE, 'two', 'createRecord in a collection the permission does not name'), 403)
      t.fails(await createSpace(s, type, 'createSpace with another skey', { skey: 'other' }), 403)
      t.fails(await s.call('procedure', 'com.atproto.space.deleteSpace', 'deleteSpace without manage delete', { body: { space: ref } }), 403)
    },
    needs,
  ),

  happy(
    "a permission set's space permission for any authority with read and manage makes, reads and manages spaces but writes nothing",
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.community`, { authority: '*', action: ['read'], manage: ['create', 'update', 'delete'] })], {
        spaces: (g) => ({ [`${g}.community`]: [`${g}.community.member`] }),
      })
      const s = await signIn(t, 'ssscomm', `include:${set.nsid}`)
      const type = `${set.group}.community`
      const ref = t.ok(await createSpace(s, type, 'createSpace')).body?.space as string
      t.ok(await listRecords(s, ref, 'listRecords'))
      t.fails(await createRecord(s, ref, `${type}.member`, 'one', 'createRecord in a declared collection without create'), 403)
      t.ok(await s.call('procedure', 'com.atproto.space.updateSpace', 'updateSpace', { body: { space: ref, policy: POLICY } }))
      t.ok(await s.call('procedure', 'com.atproto.space.deleteSpace', 'deleteSpace', { body: { space: ref } }))
    },
    needs,
  ),

  happy(
    "a permission set's space permission without collections takes the ones its space type declares",
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.chat`, { authority: '*', action: ['read', 'create'] })], {
        spaces: (g) => ({ [`${g}.chat`]: [`${g}.chat.message`] }),
      })
      const type = `${set.group}.chat`
      const ref = await spaceOf(t, 'sssdeclo', type)
      const s = await signIn(t, 'sssdecl', `include:${set.nsid}`)
      t.ok(await createRecord(s, ref, `${type}.message`, 'one', 'createRecord in the collection the space type declares'))
      t.fails(await createRecord(s, ref, `${set.group}.other`, 'two', 'createRecord in a collection the declaration does not name'), 403)
    },
    needs,
  ),

  sad(
    "a permission set's space permission without collections fails the sign-in when its space type has no declaration",
    async (t) => {
      // A grant without collections would leave the token with no write targets at all, a narrower grant than the user
      // agreed to, so a server that cannot resolve the declaration refuses: at PAR, at the sign-in, or at the token.
      const set = await publish(t, (g) => [space(`${g}.chat`, { authority: '*', action: ['read', 'create'] })])
      const account = await t.createAccount('sssnodecl')
      const client = await OAuth.start(t)
      const scope = `atproto include:${set.nsid}`
      const id = clientId(scope)
      const { res, requestUri, verifier } = await client.par(account, { client_id: id, scope })
      if (res.status >= 400) return void t.fails(res, 400)
      // A server that refuses on its authorize page sends the browser back with an error before anyone signs in.
      const back = await client.authorize(account, requestUri!, id).catch((e: Error) => {
        if (!/[?&]error=/.test(e.message)) throw e
        return { code: undefined }
      })
      if (!back.code) return
      const token = await client.token({ client_id: id, grant_type: 'authorization_code', code: back.code, code_verifier: verifier, redirect_uri: REDIRECT_URI })
      t.check(token.status >= 400, 'The token endpoint issued a token for a space grant whose declaration cannot be resolved.')
    },
    needs,
  ),

  happy(
    "a permission set's space permission may name collections outside the set's group",
    async (t) => {
      // Only the space type is held to the set's group. The collections a space holds may come from anywhere.
      const set = await publish(t, (g) => [space(`${g}.room`, { authority: '*', collection: [OUTSIDE], action: ['create'] })])
      const type = `${set.group}.room`
      const ref = await spaceOf(t, 'sssouto', type)
      const s = await signIn(t, 'sssout', `include:${set.nsid}`)
      t.ok(await createRecord(s, ref, OUTSIDE, 'one', 'createRecord in a collection under another authority'))
    },
    needs,
  ),

  sad(
    "a permission set's space permission for a space type outside the set's group grants nothing",
    async (t) => {
      const outside = 'com.example.ditto.elsewhere'
      const set = await publish(t, (g) => [repo(`${g}.note`), space(outside, { authority: '*', collection: [OUTSIDE], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'sssforeign', `include:${set.nsid}`)
      t.fails(await createSpace(s, outside, 'createSpace of a type outside the group'), 403)
      const ref = await spaceOf(t, 'sssforeigno', outside)
      t.fails(await createRecord(s, ref, OUTSIDE, 'one', 'createRecord in a space of that type'), 403)
    },
    needs,
  ),

  happy(
    "the token's scope leaves nothing missing for a client that checks it against what it asked for",
    async (t) => {
      const appview = await t.service('appview')
      const aud = `${appview.did}#bsky_appview`
      const enc = aud.replace('#', '%23')
      const set = await publish(t, (g) => [
        rpc([`${g}.getThing`], { inheritAud: true }),
        repo(`${g}.thing`),
        space(`${g}.room`, { authority: 'self', skey: 'self', collection: [`${g}.room`], action: ALL, manage: ['create'] }),
      ])
      const extra = `repo:${OUTSIDE} rpc:app.bsky.actor.getPreferences?aud=${enc} blob:*/*`
      const s = await signIn(t, 'sssscope', `include:${set.nsid}?aud=${enc} ${extra}`)
      const missing = missingScopes(s.scope, s.tokens.scope, { [set.nsid]: [rpc([`${set.group}.getThing`]), repo(`${set.group}.thing`)] })
      t.check(missing.length === 0, `The token's scope leaves out ${missing.join(', ')}: a client checking it would sign out.`)
    },
    { needs: [...needs.needs, 'appview' as const] },
  ),

  happy(
    'thirty space and repo calls sent at once on a new session all succeed',
    async (t) => {
      const set = await publish(t, (g) => [repo(`${g}.thing`), space(`${g}.room`, { authority: 'self', collection: [`${g}.room.message`], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'sssburst', `include:${set.nsid}`)
      const type = `${set.group}.room`
      const ref = t.ok(await createSpace(s, type, 'createSpace')).body?.space as string
      const calls: [string, (label: string) => Promise<Call>][] = []
      for (let i = 0; i < 10; i++) {
        calls.push([`applyWrites ${pad(i)}`, (l) => applyWrites(s, ref, `${type}.message`, [`a${i}`, `b${i}`], l, true)])
        calls.push([`listRecords ${pad(i)}`, (l) => listRecords(s, ref, l, true)])
        calls.push([`repo createRecord ${pad(i)}`, (l) => s.call('procedure', 'com.atproto.repo.createRecord', l, { quiet: true, body: { repo: s.account.did, collection: `${set.group}.thing`, rkey: `t${i}`, record: record(`${set.group}.thing`) } })])
      }
      for (const { res, label } of await burst(t, calls)) t.check(res.status === 200, `${label} answered ${res.status} ${res.error ?? ''} ${res.headers['www-authenticate'] ?? ''}`)
    },
    needs,
  ),

  happy(
    'calls in flight while the token is refreshed, then calls with the new token',
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.room`, { authority: 'self', collection: [`${g}.room.message`], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'sssrefresh', `include:${set.nsid}`)
      const ref = t.ok(await createSpace(s, `${set.group}.room`, 'createSpace')).body?.space as string
      const old = s.tokens
      const during = Array.from({ length: 12 }, (_, i) => listRecords(s, ref, `listRecords during the refresh ${pad(i)}`, true, old.access_token))
      const [refreshed, ...inflight] = await Promise.all([s.refresh('refresh while calls are in flight'), ...during])
      const next = t.ok(refreshed).body as Tokens
      // A call that raced the refresh may land either side of it: it either worked or was refused as an invalid token,
      // which a client answers by refreshing. Nothing else.
      for (const res of inflight) t.check(res.status === 200 || invalidToken(res), `A call made during the refresh answered ${res.status} ${res.error ?? ''} ${res.headers['www-authenticate'] ?? ''}`)
      s.tokens = next
      const after = await burst(t, Array.from({ length: 12 }, (_, i): [string, (l: string) => Promise<Call>] => [`listRecords with the new token ${pad(i)}`, (l) => listRecords(s, ref, l, true)]))
      for (const { res, label } of after) t.check(res.status === 200, `${label} answered ${res.status} ${res.error ?? ''} ${res.headers['www-authenticate'] ?? ''}`)
      // What the old access token does now is left to the comparison.
      await listRecords(s, ref, 'listRecords with the access token from before the refresh', false, old.access_token)
    },
    needs,
  ),

  sad(
    'two refreshes with one refresh token at once give one new token',
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.room`, { authority: 'self', collection: [`${g}.room.message`], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'sssrace', `include:${set.nsid}`)
      const ref = t.ok(await createSpace(s, `${set.group}.room`, 'createSpace')).body?.space as string
      const tab = s.client.share()
      const [won, lost] = await race(t, [() => s.refresh('refresh with the same refresh token', s.client, { quiet: true }), () => s.refresh('refresh with the same refresh token', tab, { quiet: true })])
      t.ok(won!)
      t.fails(lost!, 400, 'invalid_grant')
      // Whether the winner's tokens survive a replayed refresh token is left to the comparison: RFC 9700 section 4.14.2
      // lets a server revoke the whole grant when it sees one.
      s.tokens = won!.body as Tokens
      await listRecords(s, ref, "listRecords with the winning refresh's access token")
      await s.refresh("refresh with the winning refresh's refresh token")
    },
    needs,
  ),

  happy(
    'two tabs on one session: calls from both at once, a refresh in one, and the new token used in the other',
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.room`, { authority: 'self', collection: [`${g}.room.message`], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'ssstabs', `include:${set.nsid}`)
      const type = `${set.group}.room`
      const ref = t.ok(await createSpace(s, type, 'createSpace')).body?.space as string
      const tab = s.client.share()
      const calls: [string, (l: string) => Promise<Call>][] = []
      for (let i = 0; i < 8; i++) {
        calls.push([`tab 1 applyWrites ${pad(i)}`, (l) => applyWrites(s, ref, `${type}.message`, [`one${i}`], l, true)])
        calls.push([`tab 2 listRecords ${pad(i)}`, (l) => listRecords(s, ref, l, true, undefined, tab)])
      }
      for (const { res, label } of await burst(t, calls)) t.check(res.status === 200, `${label} answered ${res.status} ${res.error ?? ''} ${res.headers['www-authenticate'] ?? ''}`)
      const old = s.tokens
      s.tokens = t.ok(await s.refresh('refresh in tab 2', tab)).body as Tokens
      t.ok(await listRecords(s, ref, 'tab 1 listRecords with the token tab 2 got'))
      t.ok(await applyWrites(s, ref, `${type}.message`, ['after'], 'tab 1 applyWrites with the token tab 2 got'))
      t.ok(await listRecords(s, ref, 'tab 2 listRecords with its new token', false, undefined, tab))
      await listRecords(s, ref, 'tab 1 listRecords with the access token from before the refresh', false, old.access_token)
    },
    needs,
  ),

  happy(
    'a DPoP nonce from before a clock jump is answered with a new one, and the retry works',
    async (t) => {
      const set = await publish(t, (g) => [space(`${g}.room`, { authority: 'self', collection: [`${g}.room.message`], action: ALL, manage: ['create'] })])
      const s = await signIn(t, 'sssnonce', `include:${set.nsid}`)
      const ref = t.ok(await createSpace(s, `${set.group}.room`, 'createSpace')).body?.space as string
      t.ok(await listRecords(s, ref, 'listRecords'))
      // Nonces rotate every few minutes and a server takes only the last few, so ten minutes on the stored one is stale.
      await t.advanceClock(600)
      t.ok(await listRecords(s, ref, 'listRecords ten minutes later'))
      t.ok(await applyWrites(s, ref, `${set.group}.room.message`, ['late'], 'applyWrites ten minutes later'))
    },
    { needs: [...needs.needs, 'clock' as const] },
  ),

  happy(
    'a chat app signs in with permission sets for spaces, records and a service, then makes its first calls at once',
    async (t) => {
      const appview = await t.service('appview')
      const aud = `${appview.did}#bsky_appview`
      const enc = aud.replace('#', '%23')
      const account = await publish(t, (g) => [
        rpc([`${g}.actor.getProfile`], { inheritAud: true }),
        repo(`${g}.actor.profile`),
        space(`${g}.actor.private`, { authority: 'self', skey: 'self', collection: [`${g}.actor.private`], action: ALL, manage: ['create', 'update'] }),
      ])
      const community = await publish(t, (g) => [space(`${g}.community`, { authority: '*', action: ['read'], manage: ['create', 'update', 'delete'] }), blob('image/*')], {
        spaces: (g) => ({ [`${g}.community`]: [`${g}.community.member`] }),
      })
      const messaging = await publish(t, (g) => [
        space(`${g}.chat`, { authority: '*', collection: [`${g}.chat.message`], action: ALL }),
        space(`${g}.dm`, { authority: '*', action: ['read'] }),
        rpc([`${g}.getUnread`], { inheritAud: true }),
      ], { spaces: (g) => ({ [`${g}.dm`]: [`${g}.dm.message`] }) })
      const chat = `${messaging.group}.chat`
      const room = await spaceOf(t, 'ssschato', chat)
      const scopes = [`include:${account.nsid}?aud=${enc}`, `include:${community.nsid}?aud=${enc}`, `include:${messaging.nsid}?aud=${enc}`, `repo:${OUTSIDE}`, `rpc:app.bsky.actor.getPreferences?aud=${enc}`, 'blob:*/*'].join(' ')
      const s = await signIn(t, 'ssschat', scopes)
      const missing = missingScopes(s.scope, s.tokens.scope, {
        [account.nsid]: [rpc([`${account.group}.actor.getProfile`]), repo(`${account.group}.actor.profile`)],
        [messaging.nsid]: [rpc([`${messaging.group}.getUnread`])],
      })
      t.check(missing.length === 0, `The token's scope leaves out ${missing.join(', ')}: a client checking it would sign out.`)
      const proxied = (lxm: string) => (l: string) => {
        const tab = s.client.share()
        tab.headers['atproto-proxy'] = aud
        return s.call('query', lxm, l, { quiet: true, query: {} }, tab)
      }
      const first = await burst(t, [
        ['getSession', (l) => s.call('query', 'com.atproto.server.getSession', l, { quiet: true })],
        ['createSpace for the account', (l) => createSpace(s, `${account.group}.actor.private`, l, { skey: 'self', quiet: true })],
        ['createSpace for a community', (l) => createSpace(s, `${community.group}.community`, l, { quiet: true })],
        ['createRecord for the profile', (l) => s.call('procedure', 'com.atproto.repo.createRecord', l, { quiet: true, body: { repo: s.account.did, collection: `${account.group}.actor.profile`, rkey: 'self', record: record(`${account.group}.actor.profile`) } })],
        ['applyWrites in a chat room', (l) => applyWrites(s, room, `${chat}.message`, ['m1', 'm2', 'm3'], l, true)],
        ['listRecords in a chat room', (l) => listRecords(s, room, l, true)],
        ['getDelegationToken for a chat room', (l) => s.call('query', 'com.atproto.space.getDelegationToken', l, { quiet: true, query: { space: room } })],
        ['uploadBlob', (l) => s.call('procedure', 'com.atproto.repo.uploadBlob', l, { quiet: true, bytes: { data: new TextEncoder().encode('ditto'), type: 'text/plain' } })],
        ['getProfile through the service', proxied(`${account.group}.actor.getProfile`)],
        ['getUnread through the service', proxied(`${messaging.group}.getUnread`)],
        ['getPreferences through the service', proxied('app.bsky.actor.getPreferences')],
      ])
      for (const { res, label } of first) {
        // The service stand-in does not know these methods, so anything but 401 or 403 shows the PDS let the call through.
        if (label.includes('through the service')) t.check(res.status !== 401 && res.status !== 403, `${label} was refused: ${res.status} ${res.error ?? ''}`)
        else t.check(res.status === 200, `${label} answered ${res.status} ${res.error ?? ''} ${res.headers['www-authenticate'] ?? ''}`)
      }
      // The app's own calls after its first screen: a reply in the room and a read of it, with the same token.
      t.ok(await applyWrites(s, room, `${chat}.message`, ['m4'], 'applyWrites in the chat room again'))
      t.ok(await getRecord(s, room, `${chat}.message`, 'm4', 'getRecord in the chat room'))
    },
    { needs: [...needs.needs, 'appview' as const] },
  ),

  happy(
    'an app gets a space credential with a delegation token from the OAuth session, and syncs the space with it',
    async (t) => {
      // A browser app asks the PDS for a delegation token, its own server trades it for a space credential, and from
      // then on the server reads the space's oplog with that credential, without the user's session.
      const set = await publish(t, (g) => [space(`${g}.community`, { authority: '*', collection: [`${g}.community.member`], action: ALL, manage: ['create'] })])
      const type = `${set.group}.community`
      const s = await signIn(t, 'sssdeleg', `include:${set.nsid}`)
      const ref = t.ok(await createSpace(s, type, 'createSpace')).body?.space as string
      t.ok(await applyWrites(s, ref, `${type}.member`, ['one'], 'applyWrites'))
      const delegationToken = t.ok(await s.call('query', 'com.atproto.space.getDelegationToken', 'getDelegationToken with the OAuth session', { query: { space: ref } })).body?.token as string
      t.check(typeof delegationToken === 'string' && delegationToken.split('.').length === 3, `getDelegationToken gave ${delegationToken}.`)
      const key = await P256Keypair.create()
      const granted = t.ok(await t.procedure('com.atproto.space.authorizeSpaceSync', { label: 'authorizeSpaceSync with the delegation token', body: { space: ref, credentialKey: key.did(), delegationToken } }))
      const cred = new SpaceCredential(granted.body?.credential as string, key)
      t.ok(await t.query('com.atproto.space.listRecords', { label: 'listRecords with the credential', headers: await cred.headers(s.account.did), query: { space: ref, repo: s.account.did } }))
      const kem = ((await t.plcData(s.account.did)).verificationMethods ?? {}).atproto_kem
      t.check(!!kem, "The account's PLC data has no atproto_kem key.")
      for (const nsid of ['com.atproto.space.listRepoOps', 'com.atproto.space.getLatestCommit']) {
        const mac = await macRequest(kem!, COMMIT_MAC_PROFILE)
        const headers = { ...(await cred.headers(s.account.did)), 'accept-signature': mac.header }
        t.ok(await t.query(nsid, { label: `${nsid.split('.').pop()} with the credential`, headers, query: { space: ref, repo: s.account.did } }))
      }
      // The session keeps working after its delegation token was used.
      t.ok(await listRecords(s, ref, 'listRecords with the OAuth session afterwards'))
    },
    { needs: [...needs.needs, 'plc' as const] },
  ),
])
