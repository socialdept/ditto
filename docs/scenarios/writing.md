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
- `t.http(method, path, opts)` does the same for a call outside XRPC, such as an OAuth endpoint, or an XRPC method called with another HTTP method (`GET`, `POST`, `HEAD` or `OPTIONS`), recorded under its path. `form` sends a form body.
- `t.ok`, `t.fails(res, status, error?)` and `t.check` state expectations. A failed one stops the scenario.
- `t.skip(reason)` stops the scenario and reports it as skipped on that PDS, with the reason. Use it for something only the run can find out, such as a limit too large to test. When the PDS a run compares with skips, the other PDSes show a note in place of a comparison.
- `t.handle`, `t.email` and `t.password` give names unique to the run that are the same on every target, so they line up in the diff.
- `t.createAccount(name)` creates an account and returns its session.
- `t.admin()` gives admin auth for `com.atproto.admin.*` calls. Mark such a scenario with `{ needs: ['admin'] }`.
- Pass `ignore: ['contact']` on a call for body paths that may differ by configuration.
- `setup: true` on a call compares only its status and error. `quiet: true` leaves it out of the comparison, for calls whose number depends on the server's data, such as paging to the end of listRepos.
- `t.signingKey(did)` reads the DID's key from the PLC directory. Mark such a scenario with `{ needs: ['plc'] }`.
- `t.mailMark(address)` before a request and `t.mailCode(address, mark, /subject/)` after it read the emailed code from the sandbox's mail service, waiting up to 60 s. Codes are found with the target's [`mail.codes`](../expectations/mail-codes.md), or the Bluesky PDS's format. Mark such a scenario with `{ needs: ['mail'] }`. Each target's addresses use their own domain, `<target>.ditto-mail.test`, so targets can share a mail catcher.
- `OAuth.start(t)` from `src/oauth.ts` is an OAuth client for the target: `par`, `authorize`, `token`, `signIn` for all three, and `xrpc` for calls with the DPoP-bound token. It answers DPoP nonce challenges itself. Mark scenarios that sign in with `{ needs: ['oauth'] }`.
- `ConfidentialClient.create(stub.httpsUrl)` from `src/oauth.ts` is a confidential client's key and metadata. Serve `client.metadata()` as the stub's `client-metadata.json`, and add `await client.assertion(oauth.issuer, t.now())` to each PAR and token form. `{ with: other }` signs with another client's key, and `{ jti }` reuses an assertion id. Mark such a scenario with `{ needs: ['stubs', 'tls', 'oauth'] }`.
- `t.advanceClock(seconds)` moves the target's clock forward, and `t.now()` gives the target's time in Unix seconds. The OAuth client stamps its DPoP proofs with `t.now()`. Mark such a scenario with `{ needs: ['clock'] }`. It runs after every other scenario, one at a time, and the clock never moves back, so a scenario starts at whatever time the last one left.
- `{ alone: true }` runs a scenario after the others, one at a time and on one target at a time, for one that changes something they all share. `stub.rotateKey()` gives a run service a new `#atproto` key in its `did:web` document and signs with it from then on, so a scenario that calls it runs alone.
- `t.stub(services)` starts a stub service with a `did:plc` of its own, for a PDS to call out to. Name the services its DID document lists, with `{url}` as the endpoint, such as `{ ditto_stub: { type: 'DittoStub', endpoint: '{url}' } }`. `stub.respond(nsid, { status, body, delayMs })` sets what it answers to one method (200 and `{}` until then), `stub.serve({ path: json })` serves files such as OAuth client metadata, `stub.calls(nsid?)` lists every XRPC call it received, headers included, `stub.waitFor(nsid, count?, timeoutMs?)` waits for calls a PDS makes in the background, such as notifications, and `stub.serviceAuth(aud, lxm)` signs a service auth token as the stub's DID with its `#atproto` key, so a stub can act as a repo whose PDS ditto does not run. Mark such a scenario with `{ needs: ['stubs'] }`. Made-up methods go under `com.example.`, which the lexicon check leaves alone. With the stubs serving https, `stub.httpsUrl` is the same stub at `https://clients.ditto.internal/<id>`, for an OAuth `client_id`. Mark such a scenario with `{ needs: ['stubs', 'tls'] }`.
- `stub.putRecord(collection, rkey, record)` writes a record to the stub's own repo, signed with its DID's key, and the stub then answers `com.atproto.sync.getRecord` for it with a proof. Give the stub an `atproto_pds` service at `{url}` so its DID document points there. `t.txt(name, values)` sets TXT records on the run's DNS server, shared by every scenario, so use a name of your own. Together they publish a lexicon, as `suites/oauth/include.ts` does for permission sets. Mark such a scenario with `{ needs: ['stubs', 'dns'] }`.
- Every subscription a scenario opens with `t.subscribe()` is checked when the scenario passes: the frames for the accounts it made with `t.createAccount` go through the firehose verifier, and a problem fails the scenario. A commit signed with any key the account has had in the PLC directory passes.
- `new FirehoseVerifier(keyFor)` from `src/verify-firehose.ts` checks frames the way a relay does, keeping each account's last rev and MST root. Open `t.subscribe()` before the account is made so it sees the account's first commit, pass the account's frames to `checkAll`, and report each problem it returns. `state(did)` gives the last commit it accepted, and `inverted` how many commits it checked by inverting their ops.
- `t.service(name)` gives one of the run services, `relay`, `ozone`, `reports` or `appview`, as a stub with its `did:web` and signing key. The PDS calls it because its settings say to, so mark the scenario with that name in `needs`. Every scenario running at once shares it, so read its calls with `calls(nsid, { iss })`, the account whose service auth token they carry, and the token's other claims with `tokenClaims(call)`, and set answers only for methods no other scenario calls. `respond` takes `headers` too, for response headers a PDS passes back. To call the PDS as Ozone, sign with `(await t.service('ozone')).serviceAuth(aud, lxm)`, or as its labeler with `serviceAuth(aud, lxm, { iss: `${ozone.did}#atproto_labeler`, signingKey: ozone.labelKey })`. `serviceAuth` takes a null `lxm` to leave the claim out.
- `ClientApp.start(t)` (from `src/client-app.ts`) starts a stub OAuth client app that publishes its client metadata with its key, and `app.attest(aud, { forged })` signs a client attestation for a space host, or signs one with a different key. Its `clientId` goes in a space's `allowedApps`.
- `SpaceCredential.authorize(t, space, as?)` (from `src/space-credential.ts`) gets a space credential with a fresh P-256 key, through a delegation token from `as`'s PDS when given. `cred.headers(audience)` signs headers that present it, and `macRequest(kemKey, profile)` makes the `accept-signature` header that asks a repo host for a MAC.
- `t.operate('restart')` restarts the PDS, and `t.operate('backup')` backs it up, empties its data and restores the backup, returning once its health check passes again. Open subscriptions end with the old process. Mark such a scenario with `{ needs: ['restart'] }` or `{ needs: ['backup'] }`. It runs after every other scenario, one target at a time. `snapshot(t.target, fixture)` from `src/snapshot.ts` reads what the PDS holds for some accounts, and `differences(before, after)` lists what changed.
- `t.partner` is the partner PDS's context, for scenarios marked `{ needs: ['partner'] }`. See [The partner PDS](partner.md).
- `race(t, [call, call])`, imported from `src/scenario.ts`, sends two calls at once and returns them with the accepted one first, since which one wins changes from run to run.
- `t.subscribe(cursor?)` opens subscribeRepos, and `t.recordFrames(label, frames)` adds frames to the comparison, one entry each. Subscriptions close when the scenario ends.

## Random values

`t.random` gives values from the run's seed, the same on every target, so their calls still line up in the diff. Every run prints its seed, and `--seed <text>` runs with that seed again to replay a failure. Each scenario's sequence comes from the seed and the scenario's id, so adding a scenario leaves the others' values as they were.

| Method | Gives |
| --- | --- |
| `next()`, `int(min, max)`, `bool()`, `pick(items)` | Numbers, a choice from a list |
| `string(length, alphabet)` | Text from those characters |
| `rkey()` | A record key from every character the spec allows |
| `fieldName()` | A field name no lexicon is likely to use |
| `value(depth)`, `fields(count, depth)` | Data model values as JSON: Unicode strings, safe integers, booleans, null, `$bytes`, and arrays and objects of them |
| `mixCase(text)` | The same text with the case of its letters changed |

## What to expect

A check states what the spec, a lexicon or an RFC the spec relies on requires, and only that, because the checks are what judge a PDS. A status code the spec gives is a check. An error name is a check when the lexicon declares it. Anything an implementation chooses for itself, such as an undeclared error name or an optional field, is left to a comparison with `--compare`. Say in a comment which part of the spec a check comes from.

## Record lexicons

`suites/lexicons/reference.json` holds every record lexicon the reference PDS validates, and the lexicons they refer
to, as the reference built them. `src/full-record.ts` builds a record of any of them with every field filled in. When
`ci/compose.yml` moves to a new reference image, rewrite the file for the `@atproto/pds` version that image runs:

```sh
bun run lexicons --ref @atproto/pds@0.6.0
```

It reads the lexicons named in the reference's `packages/pds/lexicons.json` from the atproto repo at that tag and
checks each one against the CID the file pins. `bun run lexicons --check` compares the committed file with a fresh
fetch.
