# ditto

ditto runs the same scenarios against the reference PDS and another PDS, and reports every place the other one answers differently. Each scenario covers one behaviour, as a happy path or a sad path, and every call it makes is recorded on both servers and compared.

The reference PDS is the source of truth. A scenario states what the protocol expects, and it runs on the reference first. When the reference disagrees with a scenario, the scenario is wrong and the run says so.

## How a run judges a candidate

For each scenario, ditto runs it on the reference and on every candidate at the same time, then compares the two transcripts call by call:

- **fail**: a different status or error name, a call the candidate never reached, a broken expectation, or a response that does not validate against the lexicon.
- **drift**: the same status, but the body has a missing field, a different type or a different value, or the candidate returns an error name its lexicon does not declare.
- **note**: an extra field or a different error message. Shown with `--verbose`.

Before comparing, values that differ for no protocol reason are replaced with placeholders: DIDs (`<did:1>`), CIDs, record keys, revisions, tokens, times, the PDS's own host and DID, and the handle domain. Placeholders are numbered in the order they appear, so the same DID used twice on one server must also be the same DID twice on the other.

Responses are checked with the lexicons and libraries the reference implementation publishes (`@atproto/api`, `@atproto/lexicon`), so a candidate is judged by the reference's own rules.

## Running it

ditto needs Bun and Docker. Install the dependencies with `bun install`.

### `ditto ci`: a throwaway network

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
```

This starts a network of its own: the reference PDS, a second reference PDS as the [partner](#the-partner-pds), a PLC directory, a [Mailpit](https://mailpit.axllent.org) mail catcher and the candidate. It waits until every service is healthy, runs the scenarios in a container on that network, and removes it all, containers, volumes and network, however the run ends. Each run has its own project name and fresh secrets, keeps no data and publishes no ports, so runs never clash. A failed run writes every service's log to `reports/<project>.log`.

The candidate is a built-in name (`cocoon`) or the path of a compose file that adds one service named `candidate`, listening on `:3000`. [`ci/candidates/cocoon.yml`](ci/candidates/cocoon.yml) is the example to copy. Labels on the service say the rest:

| Label | Meaning |
| --- | --- |
| `ditto.handle-domain` | The domain new handles go under. Required. |
| `ditto.name` | The candidate's name in the report. Default: the file's name. |
| `ditto.expectations` | Where the image keeps its `.ditto.yml`. Default `/.ditto.yml`. |

An image without a `.ditto.yml` of its own can get one from the candidate file, as a compose config mounted into the container with `ditto.expectations` naming it. `cocoon.yml` does this for upstream Cocoon, only while its default image runs, so a fork's build passed with `--image` is read from its own file.

The candidate gets the admin password from `DITTO_ADMIN_PASSWORD`, the PLC directory at `http://plc:2582` and SMTP at `mailpit:1025`. Everything speaks plain HTTP by container name.

| Option | Meaning |
| --- | --- |
| `--image <image>` | The candidate image to test, such as a fork's build. Sets `DITTO_CANDIDATE_IMAGE` for the compose file. |
| `--logs <file>` | Where a failed run writes the service logs. |
| `--keep` | Leave the network running after the run, to look into it. |

[`ci/github-actions.example.yml`](ci/github-actions.example.yml) runs it on every push of a PDS repo.

### PDSes you already run

Write a targets file (see `targets.example.json`) naming each PDS's URL, handle domain and admin password, then:

```sh
bun src/cli.ts run --targets targets.json
```

`reference` names the target whose answers count as correct, and `partner` a second reference PDS for migration. A target's `mail` is the API base URL of the mail catcher it sends to, and `mailKind` says which kind it is: `mailpit` (the default), `mailhog`, or `atmosfera`. Without `mail`, the scenarios that read an emailed code are skipped. `plc` is the PLC directory, needed by the identity and migration checks.

### An Atmosfera sandbox

With Atmosfera, a tool that runs local AT Protocol networks as sandboxes:

```sh
bun src/cli.ts run --atmos bench
```

This reads the sandbox's PDSes and admin password, then runs ditto again in a container on the sandbox's network, where each PDS answers at `http://<name>:3000`. The reference is the sandbox's first reference PDS, a second reference PDS is the partner, and every other PDS is a candidate. Migration needs the partner's `preferences` setting on.

Options:

| Option | Meaning |
| --- | --- |
| `--candidate <name>` | Compare only this candidate. Repeatable. |
| `--suite <prefix>` | Only suites whose name starts with this, such as `server.sessions`. Repeatable. |
| `--grep <text>` | Only scenarios whose title contains this. |
| `--kind happy\|sad` | Only happy paths or only sad paths. |
| `--json <file>` | Write the full results, every normalized call included. |
| `--junit <file>` | Write JUnit XML for CI: one test suite per candidate, one test case per scenario. Fail, xpass and scenarios the reference disagrees with are failures, skip and xfail are skipped, drift passes with its findings in the output. |
| `--timings` | Show each method's median and 95th percentile response time, reference against each candidate. |
| `--verbose` | Show notes as well as drift and failures. |

With `ci` and `--atmos`, files given to `--json` and `--junit` must be inside the ditto folder, which the run's container mounts.

`bun src/cli.ts list` lists the scenarios. The run exits with 1 when any candidate fails or any scenario disagrees with the reference.

## Known results: `.ditto.yml`

A PDS records what it knows about itself in a `.ditto.yml` in its own repo: failures it has not fixed yet, differences it makes on purpose, and scenarios it does not implement.

The image carries it, so the expectations always match the build being tested. Copy it in from the Dockerfile:

```dockerfile
COPY .ditto.yml /.ditto.yml
# Only needed for another path:
LABEL ditto.expectations=/.ditto.yml
```

With `ci` and `--atmos`, ditto finds the candidate's running container and reads the file from it. It looks at the path in the `ditto.expectations` label, or at `/.ditto.yml` when there is no label. A label that names a missing file is an error.

`--expectations <file>` takes the file from disk instead, which is handy while editing it. Use `--expectations <name>=<file>` when there is more than one candidate. A targets file can also give `expectations` on the target, as a path relative to the targets file. The run's first lines say where each candidate's expectations came from.

```yaml
expectations:
  # Known failure, to be fixed. Narrowed to the call that fails, so any other failure still shows.
  - scenario: repo.records.create-record-refuses-a-post-that-fails-its-lexicon
    status: fail
    reason: Record validation is not built yet.
    bug: https://github.com/example/pds/issues/12
    match:
      label: com.atproto.repo.createRecord

  # Deliberate difference. Only the findings that match are forgiven.
  - scenario: server.*
    status: differs
    reason: The missing-token error is named Unauthorized on purpose.
    match:
      - detail: "Error Unauthorized, reference AuthMissing."
      - detail: "Lexicon: Unauthorized is not declared*"

  # Not implemented. Not run.
  - scenario: repo.blobs.*
    status: skip
    reason: Blob storage is tested in its own suite.
```

- `scenario` is an id from `ditto list`, or a prefix ending in `*`.
- `status` is `fail`, `differs` or `skip`, and every entry needs a `reason`. `bug` is optional.
- `mail.codes` sets how ditto finds the code in this PDS's emails: a regular expression, or a list of them, tried in order, and the first match in a message is the code. Without it, ditto looks for the reference PDS's format, `\b[A-Z0-9]{5}-[A-Z0-9]{5}\b`. A PDS that formats codes another way declares it here instead of failing every email flow:

  ```yaml
  mail:
    # Email verification codes are two groups of six, the rest two groups of five.
    codes: '\b[A-Z0-9]{5,6}-[A-Z0-9]{5,6}\b'
  ```

- `oauth.sign-in` says how ditto gets through this PDS's OAuth sign-in and consent pages. See [OAuth sign-in](#oauth-sign-in).
- `match` narrows an entry to findings whose `label` (the step), `path` (the body path, `[]` for any index) and `detail` (the finding's text) match. Patterns are whole strings with `*` as a wildcard. A list matches any of its items.

How entries change the result:

| Status | Scenario fails | Scenario passes |
| --- | --- | --- |
| `fail` | `xfail`, the run stays green | `xpass`, the run fails until the entry is removed |
| `differs` | matching findings become notes, and the rest still count | the entry is listed as doing nothing |
| `skip` | not run | not run |

A `fail` entry with a `match` only covers failures it matches. A scenario that fails some other way still fails. Entries that name no scenario, and entries that did nothing in a run, are listed after the results, so the file does not go stale.

`--write-expectations <file>` adds a `fail` entry for every scenario the candidate fails or drifts on, keeping every entry already there. It is a starting point: replace each generated reason with the real one.

The format borrows from existing conformance suites: strict expected failures from pytest's `xfail(strict=True)`, a required reason and trailing wildcards from Chromium's TestExpectations, per-finding granularity from the web-platform-tests expectation metadata, and skipping unimplemented cases from Autobahn's `exclude-cases`.

## Suites

| Suite | Covers |
| --- | --- |
| `server.accounts`, `server.sessions` | Account creation, sign-in, refresh, sign-out, describeServer. |
| `server.identity` | Service-auth tokens, checked against the DID's key, and handle resolution and changes. |
| `server.lifecycle` | App passwords, checkAccountStatus, deactivation and activation. |
| `server.email` | Email confirmation, password reset, email change, account deletion and PLC operation signing, each with the emailed code and with a wrong one. Email sign-in codes. |
| `repo.records`, `repo.writes`, `repo.blobs` | Record reads and writes, applyWrites, swaps, validation, blobs. |
| `sync.repo` | getRepo CARs and getRecord proofs, verified with `@atproto/repo`, plus getBlocks, getLatestCommit, getRepoStatus, listRepos. |
| `sync.firehose` | subscribeRepos events after account creation, writes, applyWrites and takedowns, signed commits, the since chain, cursor replay, FutureCursor. |
| `admin.accounts`, `admin.moderation`, `admin.invites` | Admin account changes, repo, record and blob takedowns, invite codes. |

| `migration.account` | Moving an account in from another PDS and out to one, in the order [PDS MOOver](https://pdsmoover.com) uses: service auth, createAccount with the existing DID, a new session, importRepo, every blob from listBlobs with a listMissingBlobs catch-up, preferences, the PLC update with the user's own rotation key first, activate and deactivate. Then a write on the new PDS, verified against the DID's new key. An interrupted move that resumes and catches the repo up with `getRepo` since the new PDS's revision. A move back to a PDS the account left, listMissingBlobs paging, a deactivated account serving blobs to its owner, describeRepo of a taken-down repo, and rotation key changes that keep the rest of the identity or drop the PDS's key. Refusals of a wrong password on a half-moved account, and of createAccount without service auth or with a token for another method or service. |
| `oauth.flow` | OAuth as an app signs in, with the outline of PDS MOOver's OAuth tests: the metadata, PAR, signing in and consenting, the token exchange, and XRPC calls with the DPoP-bound token. Refresh rotation, revocation, a refused consent, and a session limited to the `atproto` scope. Refusals of a wrong PKCE verifier, a reused code, PAR without a nonce, PKCE or with the plain method, a redirect URI the client does not list, and DPoP proofs that are replayed or come from another key. |

### OAuth sign-in

The OAuth scenarios sign in as a loopback client (`http://localhost`, redirecting to `http://127.0.0.1/callback`), with PKCE and a DPoP key, as a native app does. PAR, the token endpoint, revocation and the XRPC calls are protocol, so they are recorded and compared. Signing in and consenting happen on the server's own pages, which no spec describes, so the PDS says how to get through them, under `oauth` in its `.ditto.yml`. ditto plays that part like a browser, unrecorded, and takes the authorization code from where it ends. The reference and the partner use the reference's own, written the same way in [`src/reference-sign-in.yml`](src/reference-sign-in.yml).

A candidate without one skips the scenarios that sign in. The metadata and PAR checks still run.

**Steps.** A list of requests under `sign-in.steps`, each a `get` or a `post` of a path on the PDS, with an optional `form` or `json` body and `headers`. ditto keeps cookies and never follows redirects itself, so each step names where it goes next. This is Cocoon's:

```yaml
oauth:
  sign-in:
    steps:
      # Not signed in, so the authorize page sends the browser to the sign-in form.
      - get: '{oauth.authorize_url}'
      - post: '{response.location}'
        form: { username: '{account.handle}', password: '{account.password}', query_params: '{response.location.query}' }
      # Signing in sends it back to the consent page.
      - get: '{response.location}'
      - post: /oauth/authorize
        form: { request_uri: '{oauth.request_uri}', accept_or_reject: '{oauth.consent}' }
```

Every value starts with where it comes from:

| Value | Meaning |
| --- | --- |
| `{account.handle}`, `{account.did}`, `{account.password}` | The account signing in. |
| `{oauth.issuer}` | The PDS's issuer URL from its metadata. |
| `{oauth.client_id}`, `{oauth.request_uri}` | From the authorization request, spelled as OAuth spells them. |
| `{oauth.authorize_url}` | The authorize page with `client_id` and `request_uri`, as the app opens it. |
| `{oauth.consent}` | `accept`, or `reject` for the scenario that refuses. |
| `{response.location}`, `{response.location.query}` | Where the previous step's answer redirects, and that query without the `?`. |
| `{response.body.PATH}` | A field of the previous step's JSON answer, such as `{response.body.account.did}`. |
| `{cookie.NAME}` | A cookie the PDS set at any point in the sign-in. |

Add `|urlencode` to encode a value for a query string, as in `{account.handle|urlencode}`. `when: accept` or `when: reject` runs a step for one consent only. The sign-in ends at the last step's redirect, or at `sign-in.callback` when that names the URL, such as `callback: '{response.body.url}'`. Its query carries `code`, `state` and `iss`, or `error`. An unknown value or filter is refused when the `.ditto.yml` is read. A step that answers 400 or more, or a value with nothing to fill it, stops the sign-in with the step's number.

**A module**, for a sign-in steps cannot express. `sign-in.module` names a TypeScript file, relative to the `.ditto.yml`, and the image carries it beside it:

```yaml
oauth:
  sign-in:
    module: ./ditto-sign-in.ts
```

```ts
export default async function signIn(o) {
  // o.account and o.oauth hold the same values steps name: o.account.handle, o.oauth.authorizeUrl and so on.
  // o.fetch keeps cookies, takes paths or the server's public URLs and never follows redirects.
  const page = await o.fetch(o.oauth.authorizeUrl)
  // ...sign in and consent...
  return callbackUrl
}
```

It returns the callback URL. ditto runs the module's code, so only use one with a PDS whose code you trust, such as your own.

### The partner PDS

Migration needs a second PDS. A second reference PDS in the sandbox becomes the **partner**: never a candidate, it is the other end of each move, so every move has the reference implementation on one side. With `--targets`, name it with `"partner"` beside `"reference"`. Scenarios that need it declare `{ needs: ['partner'] }` and are skipped without one.

In a scenario, `t.partner` is a context for the partner PDS. Its calls join the transcript as setup steps labelled `partner …`, so only their status and error are compared. Its handles carry a short code for the target they belong to, since every target's run shares the partner.

## Writing scenarios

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

- `t.query` and `t.procedure` make a call and record it. They never throw on an error status.
- `t.http(method, path, opts)` does the same for a call outside XRPC, such as an OAuth endpoint, recorded under its path. `form` sends a form body.
- `t.ok`, `t.fails(res, status, error?)` and `t.check` state expectations. A failed one stops the scenario.
- `t.handle`, `t.email` and `t.password` give names unique to the run that are the same on every target, so they line up in the diff.
- `t.createAccount(name)` creates an account and returns its session.
- `t.admin()` gives admin auth for `com.atproto.admin.*` calls. Mark such a scenario with `{ needs: ['admin'] }`.
- Pass `ignore: ['contact']` on a call for body paths that may differ by configuration.
- `setup: true` on a call compares only its status and error. `quiet: true` leaves it out of the comparison, for calls whose number depends on the server's data, such as paging to the end of listRepos.
- `t.signingKey(did)` reads the DID's key from the PLC directory. Mark such a scenario with `{ needs: ['plc'] }`.
- `t.mailMark(address)` before a request and `t.mailCode(address, mark, /subject/)` after it read the emailed code from the sandbox's mail service, waiting up to 60 s. Codes are found with the candidate's `mail.codes`, or the reference format. Mark such a scenario with `{ needs: ['mail'] }`. Each target's addresses use their own domain, `<target>.ditto-mail.test`, so targets can share a mail catcher.
- `OAuth.start(t)` from `src/oauth.ts` is an OAuth client for the target: `par`, `authorize`, `token`, `signIn` for all three, and `xrpc` for calls with the DPoP-bound token. It answers DPoP nonce challenges itself. Mark scenarios that sign in with `{ needs: ['oauth'] }`.
- `t.partner` is the partner PDS's context, for scenarios marked `{ needs: ['partner'] }`. See [The partner PDS](#the-partner-pds).
- `t.subscribe(cursor?)` opens subscribeRepos, and `t.recordFrames(label, frames)` adds frames to the comparison, one entry each. Subscriptions close when the scenario ends.
- `{ quirk: '...' }` on a scenario records a known bug in the reference. Expectations still judge every target, and differences from the reference become notes.

Keep expectations to what the protocol requires, and let the comparison catch everything else. A status code is an expectation. The exact error name the reference picked is left to the comparison, unless the lexicon declares it.

## Tests

`bun test` runs ditto's own tests for the normalizer and the comparison.
