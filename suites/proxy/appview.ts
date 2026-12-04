// Calls the PDS sends to its AppView without an atproto-proxy header: the app.bsky methods a Bluesky client makes. The
// PDS is set up with did:web:appview.ditto.test as its AppView. The AppView is shared by every scenario running at
// once, so each method here is called by this suite only, and its calls are read by the account that made them.

import { happy, sad, suite, tokenClaims } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'appview' as const] }

/** Queries a client makes on most screens, with a query and the smallest answer the lexicon allows. */
const QUERIES: [nsid: string, query: (did: string) => Record<string, string>, body: unknown][] = [
  ['app.bsky.feed.getTimeline', () => ({ limit: '10' }), { feed: [] }],
  ['app.bsky.feed.getAuthorFeed', (did) => ({ actor: did, limit: '10' }), { feed: [] }],
  ['app.bsky.actor.getProfiles', (did) => ({ actors: did }), { profiles: [] }],
  ['app.bsky.actor.searchActors', () => ({ q: 'ditto' }), { actors: [] }],
  ['app.bsky.actor.getSuggestions', () => ({ limit: '5' }), { actors: [] }],
  ['app.bsky.notification.listNotifications', () => ({ limit: '10' }), { notifications: [] }],
  ['app.bsky.notification.getUnreadCount', () => ({}), { count: 0 }],
]

export default suite('proxy.appview', [
  happy(
    'the app.bsky queries a client makes go to the AppView with service auth for each method',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('avqueries')
      for (const [nsid, query, body] of QUERIES) {
        await appview.respond(nsid, { body })
        t.ok(await t.query(nsid, { auth: { bearer: s.accessJwt }, query: query(s.did) }))
        const [call] = await appview.calls(nsid, { iss: s.did })
        if (!call) {
          t.check(false, `${nsid} did not reach the AppView.`)
          continue
        }
        const claims = tokenClaims(call)
        t.check(claims?.aud === appview.did, `${nsid}: the service auth token's aud is ${claims?.aud}.`)
        t.check(claims?.lxm === nsid, `${nsid}: the service auth token's lxm is ${claims?.lxm}.`)
        for (const [k, v] of Object.entries(query(s.did))) t.check(call.query[k] === v, `${nsid}: the AppView did not receive ${k}.`)
      }
    },
    needs,
  ),

  happy(
    'an app.bsky procedure goes to the AppView with its body',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('avseen')
      const nsid = 'app.bsky.notification.updateSeen'
      const seenAt = new Date().toISOString()
      await appview.respond(nsid, { body: {} })
      t.ok(await t.procedure(nsid, { auth: { bearer: s.accessJwt }, body: { seenAt } }))
      const [call] = await appview.calls(nsid, { iss: s.did })
      t.check(call, 'updateSeen did not reach the AppView.')
      t.check((call?.body as { seenAt?: string })?.seenAt === seenAt, 'The AppView did not receive the body.')
      t.check(call && tokenClaims(call)?.lxm === nsid, 'The service auth token is not for updateSeen.')
    },
    needs,
  ),

  happy(
    'resolveDid, resolveIdentity, refreshIdentity and checkHandleAvailability go to the AppView with service auth',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('avidentity')
      const auth = { bearer: s.accessJwt }
      // The AppView answers about its own DID, the same on every target, since each method's answer is shared.
      const didDoc = { id: appview.did }
      const identity = { did: appview.did, handle: 'handle.invalid', didDoc }
      const handle = t.handle('avfree')
      const calls: [kind: 'query' | 'procedure', nsid: string, input: Record<string, string>, body: unknown][] = [
        ['query', 'com.atproto.identity.resolveDid', { did: appview.did }, { didDoc }],
        ['query', 'com.atproto.identity.resolveIdentity', { identifier: appview.did }, identity],
        ['procedure', 'com.atproto.identity.refreshIdentity', { identifier: appview.did }, identity],
        ['query', 'com.atproto.temp.checkHandleAvailability', { handle }, { handle: 'avfree.invalid', result: { $type: 'com.atproto.temp.checkHandleAvailability#resultAvailable' } }],
      ]
      for (const [kind, nsid, input, body] of calls) {
        await appview.respond(nsid, { body })
        const res = kind === 'query' ? await t.query(nsid, { auth, query: input }) : await t.procedure(nsid, { auth, body: input })
        t.ok(res)
        const [call] = await appview.calls(nsid, { iss: s.did })
        if (!call) {
          t.check(false, `${nsid} did not reach the AppView.`)
          continue
        }
        const claims = tokenClaims(call)
        t.check(claims?.aud === appview.did, `${nsid}: the service auth token's aud is ${claims?.aud}.`)
        t.check(claims?.lxm === nsid, `${nsid}: the service auth token's lxm is ${claims?.lxm}.`)
      }
    },
    needs,
  ),

  sad(
    'an error from the AppView reaches the caller with its status and name',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('averror')
      const nsid = 'app.bsky.feed.getActorLikes'
      await appview.respond(nsid, { status: 400, body: { error: 'BlockedActor', message: 'ditto' } })
      t.fails(await t.query(nsid, { auth: { bearer: s.accessJwt }, query: { actor: s.did } }), 400, 'BlockedActor')
    },
    needs,
  ),
])
