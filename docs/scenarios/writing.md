# Writing scenarios

Suites live in `suites/`, one file per area, each exporting a `suite`:

```ts
import { happy, sad, suite } from '../../src/scenario.ts'

export default suite('server.sessions', [
  happy('createSession signs in with the handle', async (t) => {
    const s = await t.createAccount('byhandle')
    const res = t.ok(await t.procedure('com.atproto.server.createSession', { body: { identifier: s.handle, password: s.password } }))
    t.check(res.body.did === s.did, 'Signed in as another DID.')
  }),

  sad('createSession refuses a wrong password', async (t) => {
    const s = await t.createAccount('wrongpw')
    t.fails(await t.procedure('com.atproto.server.createSession', { body: { identifier: s.handle, password: 'wrong' } }), 401)
  }),
])
```

## The context

- `t.query` and `t.procedure` make a call and record it. They never throw on an error status.
- `t.http(method, path, opts)` does the same for a call outside XRPC, such as an OAuth endpoint, recorded under its path. `form` sends a form body.
- `t.ok`, `t.fails(res, status, error?)` and `t.check` state expectations. A failed one stops the scenario.
- `t.handle`, `t.email` and `t.password` give names unique to the run that are the same on every target, so they line up in the diff.
- `t.createAccount(name)` creates an account and returns its session.
- `t.admin()` gives admin auth for `com.atproto.admin.*` calls. Mark such a scenario with `{ needs: ['admin'] }`.
- Pass `ignore: ['contact']` on a call for body paths that may differ by configuration.
- `setup: true` on a call compares only its status and error. `quiet: true` leaves it out of the comparison, for calls whose number depends on the server's data, such as paging to the end of listRepos.
- `t.signingKey(did)` reads the DID's key from the PLC directory. Mark such a scenario with `{ needs: ['plc'] }`.
- `t.mailMark(address)` before a request and `t.mailCode(address, mark, /subject/)` after it read the emailed code from the sandbox's mail service, waiting up to 60 s. Codes are found with the candidate's [`mail.codes`](../expectations/mail-codes.md), or the reference format. Mark such a scenario with `{ needs: ['mail'] }`. Each target's addresses use their own domain, `<target>.ditto-mail.test`, so targets can share a mail catcher.
- `OAuth.start(t)` from `src/oauth.ts` is an OAuth client for the target: `par`, `authorize`, `token`, `signIn` for all three, and `xrpc` for calls with the DPoP-bound token. It answers DPoP nonce challenges itself. Mark scenarios that sign in with `{ needs: ['oauth'] }`.
- `t.partner` is the partner PDS's context, for scenarios marked `{ needs: ['partner'] }`. See [The partner PDS](partner.md).
- `t.subscribe(cursor?)` opens subscribeRepos, and `t.recordFrames(label, frames)` adds frames to the comparison, one entry each. Subscriptions close when the scenario ends.
- `{ quirk: '...' }` on a scenario records a known bug in the reference. Expectations still judge every target, and differences from the reference become notes.

## What to expect

Keep expectations to what the protocol requires, and let the comparison catch everything else. A status code is an expectation. The exact error name the reference picked is left to the comparison, unless the lexicon declares it.
