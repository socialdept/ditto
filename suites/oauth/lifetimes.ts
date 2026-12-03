// OAuth token and session lifetimes, from the OAuth spec's "Tokens and Session Lifetime". Each scenario moves the
// server's clock forward past a limit, so they only run on targets whose clock ditto can move.
//
// "access token lifetimes should be less than 30 minutes in all situations." oauth.flow checks the lifetime a server
// reports, and these check it holds to what it reports. For public clients, "overall session lifetime and the lifetime
// of individual refresh tokens should both be limited to 2 weeks." ditto's client is a public client.

import { OAuth } from '../../src/oauth.ts'
import { sad, suite, type Context } from '../../src/scenario.ts'

const timed = { needs: ['oauth' as const, 'clock' as const] }
const HOUR = 60 * 60
const DAY = 24 * HOUR
const TWO_WEEKS = 14 * DAY

/** An account and an OAuth client signed in as it. */
async function signedIn(t: Context, name: string) {
  const account = await t.createAccount(name, {})
  const client = await OAuth.start(t)
  const { tokens } = await client.signIn(account)
  return { account, client, tokens }
}

export default suite('oauth.lifetimes', [
  sad(
    'an expired access token is refused, and refreshing gives a new one',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'expired')
      const seconds = tokens.expires_in
      if (typeof seconds !== 'number' || seconds <= 0) return t.check(false, `The token response gives expires_in ${seconds}.`)
      await t.advanceClock(seconds + 60)
      t.fails(await client.xrpc('query', 'com.atproto.server.getSession', tokens.access_token, { label: 'getSession a minute after expires_in' }), 401)
      const next = t.ok(await client.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token! }, { label: 'refresh' }))
      t.ok(await client.xrpc('query', 'com.atproto.server.getSession', next.body?.access_token, { label: 'getSession with the new token' }))
    },
    timed,
  ),

  sad(
    'a refresh token is refused after 2 weeks',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'refresh2w')
      await t.advanceClock(TWO_WEEKS + HOUR)
      t.fails(await client.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token! }, { label: 'refresh 2 weeks and an hour later' }), 400, 'invalid_grant')
    },
    timed,
  ),

  sad(
    'a session ends after 2 weeks even when it keeps refreshing',
    async (t) => {
      const { client, tokens } = await signedIn(t, 'session2w')
      let refresh = tokens.refresh_token!
      // Every refresh token here is at most 4 days old, so only the session's own limit can end it.
      for (const day of [4, 8, 12]) {
        await t.advanceClock(4 * DAY)
        const res = t.ok(await client.token({ grant_type: 'refresh_token', refresh_token: refresh }, { label: `refresh on day ${day}` }))
        refresh = res.body?.refresh_token
      }
      await t.advanceClock(TWO_WEEKS + HOUR - 12 * DAY)
      t.fails(await client.token({ grant_type: 'refresh_token', refresh_token: refresh }, { label: 'refresh 2 weeks and an hour after signing in' }), 400, 'invalid_grant')
    },
    timed,
  ),
])
