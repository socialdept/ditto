// Checks the run's AppView stand-in before scenarios rely on it. The PDS is set up with did:web:appview.ditto.test as
// its AppView, so app.bsky methods it does not serve itself go there with service auth, and preferences stay local.

import { happy, suite, tokenClaims } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'appview' as const] }
const PROFILE = 'app.bsky.actor.getProfile'
const LABELER = 'did:web:labeler.ditto.test'

export default suite('stubs.appview', [
  happy(
    'an app.bsky query goes to the AppView with service auth for it',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('avprofile')
      // getProfile is called by no other scenario, so this answer touches no other scenario.
      await appview.respond(PROFILE, { body: { did: s.did, handle: s.handle }, headers: { 'atproto-content-labelers': LABELER } })
      const res = t.ok(await t.query(PROFILE, { auth: { bearer: s.accessJwt }, headers: { 'atproto-accept-labelers': LABELER }, query: { actor: s.did } }))
      t.check(res.body?.did === s.did, 'The answer is not the one the AppView gave.')
      const [call] = await appview.calls(PROFILE, { iss: s.did })
      t.check(call, 'The AppView received no call from this account.')
      const claims = call ? tokenClaims(call) : undefined
      t.check(claims?.aud === appview.did, `The service auth token's aud is ${claims?.aud}.`)
      t.check(claims?.lxm === PROFILE, `The service auth token's lxm is ${claims?.lxm}.`)
      t.check(call?.headers['atproto-accept-labelers'] === LABELER, 'The PDS did not pass atproto-accept-labelers on.')
      t.check(res.headers?.['atproto-content-labelers'] === LABELER, 'The PDS did not pass atproto-content-labelers back.')
    },
    needs,
  ),

  happy(
    'preferences are kept on the PDS and never reach the AppView',
    async (t) => {
      const appview = await t.service('appview')
      const s = await t.createAccount('avprefs')
      const auth = { bearer: s.accessJwt }
      const preferences = [{ $type: 'app.bsky.actor.defs#adultContentPref', enabled: false }]
      t.ok(await t.procedure('app.bsky.actor.putPreferences', { auth, body: { preferences } }))
      const res = t.ok(await t.query('app.bsky.actor.getPreferences', { auth }))
      t.check(res.body?.preferences?.[0]?.$type === 'app.bsky.actor.defs#adultContentPref', 'getPreferences did not return what was put.')
      const calls = (await appview.calls(undefined, { iss: s.did })).filter((c) => c.nsid.endsWith('Preferences'))
      t.check(calls.length === 0, `The AppView received ${calls.map((c) => c.nsid).join(', ')}.`)
    },
    needs,
  ),
])
