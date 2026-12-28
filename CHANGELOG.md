# Changelog

All notable changes to ditto are documented in this file. Until 1.0, a minor version (0.2, 0.3) can break existing setups, and its entry says what to change.

## Version 0.2.17

### Added
- **Spaces through OAuth sessions.** `oauth.space-session` signs in with permission sets that carry `space:` permissions and uses spaces the way a browser app does. It covers `authority: self` with `skey: self`, any authority with read and manage, collections taken from the space type's declaration and a declaration that does not resolve, and collections outside the set's group. It also sends 30 calls at once with one DPoP key, refreshes while calls are in flight, races two refreshes with one refresh token, shares a session between two tabs, gets a new nonce after a clock jump, signs in the way a chat app does with three permission sets, and trades a delegation token from the session for a space credential that syncs the space. `src/permission-set.ts` publishes the permission sets, for `oauth.include` too.
- **A space credential from another server.** `space.sync` reads a writer's repo with a credential its space authority signed elsewhere, played by a stub DID.

### Changed
- `invalid_token` is a declared auth error, so the 401 for an old access token no longer shows as an undeclared error name.
- A sign-in step that finds no value says where the step before sent the browser, which shows the `error=` an authorize page redirected with.
- The Bluesky candidate's file records that the losing refresh of two at once answers 500 `server_error`, where RFC 6749 names `invalid_grant`.

## Version 0.2.16

### Added
- **Benchmarks.** `ditto bench <candidate>` fills the candidate and a Bluesky PDS with the same accounts and records, from `tiny` to `L`, runs writes, reads, sync, firehose, AppView forwarding and large-account workloads against each one with the same CPU and memory limits, and reports throughput, latency, CPU, memory and disk side by side.

## Version 0.2.15

### Added
- **A record of every type the reference validates.** `lexicons.records` writes one record of each of the 38 types, with every field its lexicon defines filled in, so a PDS missing a lexicon a field refers to, such as `com.atproto.repo.strongRef` in a follow's `via`, is caught. The lexicons are the reference's own, written to `suites/lexicons/reference.json` by `bun run lexicons`, which checks each against the CID the reference pins.
- **Every OAuth scope type, alone and together.** The scope scenarios cover every permission and every check the reference PDS makes on them, from its own `@atproto/oauth-scopes` and `@atproto/pds` 0.7.1. `oauth.scopes` covers each `repo:`, `rpc:`, `blob:`, `account:` and `identity:` form, the methods no OAuth session may call, and invalid permissions. The new `oauth.transition` holds `atproto` alone and the transition scopes, `oauth.combinations` signs in for scopes the way apps ask for them together, and `oauth.space` covers `space:` permissions for permissioned spaces. The shared sign-in is in `src/scope-session.ts`.

### Changed
- **The reference PDS is 0.4.7001** (`@atproto/pds` 0.7.1). It refuses a `$bytes` that is not base64 and a `$link` that is not a CID, so their known results are gone from the Bluesky candidate's file. Its `getAccountInfo` names the invite code an account signed up with only when invite codes are required, so that scenario checks the code only when it is there. The record lexicons in `suites/lexicons/reference.json` come from 0.7.1 and are the same as 0.6.0.

## Version 0.2.14

### Added
- **Restart and backup scenarios.** `persistence.restart` and `persistence.backup` check that accounts, repos, blobs, takedowns, invite codes, sessions, emailed codes and the firehose's seq survive a restart, and a backup with the data emptied and the backup restored. `ditto ci` carries out each action on the host, through a folder mounted at `/control` in the run's container. Scenarios ask for one with `t.operate('restart')` or `t.operate('backup')` and `needs: ['restart']` or `['backup']`.
- **Backup labels for candidates.** `ditto.data` names the data directory, and the optional `ditto.backup` and `ditto.restore` let a PDS back up and restore with its own commands. The PDS data directories in `ditto ci` are now volumes, so they survive a restart.
- **A snapshot command.** `ditto snapshot <url> <accounts.json> --admin-password <password>` prints what a PDS holds for some accounts as JSON, to compare two PDSes or one PDS before and after a change.

## Version 0.2.13

### Added
- **GREASE scenarios.** `grease.records` and `grease.xrpc` send what the spec allows and the reference's own clients never send: fields with random names and values in records, which must come back byte for byte with the CID their content gives, an unknown `$type` in an open union, random record keys, query parameters and body fields no lexicon defines, and handles in mixed case.
- **Random values from a seed.** `t.random` gives a scenario values from the run's seed, the same on every target. Each run prints its seed, and `--seed` replays one.

## Version 0.2.12

### Added
- **The remaining identity and invite methods.** `server.identity` checks that reserveSigningKey gives the same key for the same DID and a new one otherwise. `admin.invites` checks that getAccountInviteCodes lists the codes made for the account, leaves out used ones when `includeUsed` is false and disabled ones always, and refuses a call without auth. `proxy.appview` checks that resolveDid, resolveIdentity, refreshIdentity and checkHandleAvailability, which the reference does not serve itself, reach the AppView with service auth.
- **More rate limit scenarios.** `server.ratelimits` checks the bypass key, 25 OAuth sign-in attempts in 5 minutes for an identifier from one address, and 50 PAR requests in 5 minutes for a public client from one address.
- **A rate limit bypass key for each run.** `ditto ci` makes `DITTO_RATE_LIMIT_BYPASS_KEY`, which the Bluesky PDSes take as `PDS_RATE_LIMIT_BYPASS_KEY`. A target's `rateLimitBypassKey` holds it.
- **Headers for an OAuth client.** `OAuth.headers` are sent on every call the client makes, sign-in included, such as an `X-Forwarded-For` address.

## Version 0.2.11

### Added
- **Run services over https.** The stubs start an AppView, a moderation service and a relay once per run, at `appview`, `ozone` and `relay.ditto.test` with `did:web` identities, and serve stubs' files at `https://clients.ditto.internal/<id>` for OAuth `client_id`s. Each run makes a new certificate authority with `openssl` and mounts it at `/ditto-tls/ca.pem`. Scenarios use them with `t.service(name)`, `stub.httpsUrl` and `needs: ['tls']`, and a candidate lists what it is set up with in the `ditto.services` label.
- **https sanity checks.** `stubs.tls` checks that the PDS reaches a `did:web` service through `atproto-proxy` and fetches OAuth client metadata from an https host, so a broken network shows up on its own.
- **Ozone and AppView stand-ins.** The Bluesky PDSes use `ozone.ditto.test` as their moderation and report service and `appview.ditto.test` as their AppView. `stubs.ozone` and `stubs.appview` check reports, moderation calls signed as the service, `app.bsky` proxying with labeler headers, and preferences kept on the PDS. `tokenClaims(call)` reads a stub call's service auth claims, and `respond` takes response `headers`.
- **Confidential OAuth clients.** `oauth.confidential` signs in with `private_key_jwt` from metadata on an https host, refuses bad, missing and reused assertions, and checks the 180-day refresh token limit with the clock. `ConfidentialClient` in `src/oauth.ts` builds the metadata and assertions.
- **Moderation through the moderation service.** `admin.service` takes down repos, records and blobs with tokens signed as the moderation service, and checks that tokens for another audience, another method, or past their expiry are refused.
- **A DNS server for the run.** The stubs answer DNS on port 53 for the TXT records scenarios set with `t.txt(name, values)`, and the Bluesky PDSes use it, labeled `ditto.services: dns`. Each run gets a subnet of its own so the stubs can have a fixed address. A stub keeps a signed repo with `stub.putRecord`, and answers `sync.getRecord` for it with a proof.
- **Permission sets.** `oauth.include` publishes permission sets as lexicons, signs in with `include:` scopes, and checks the namespace, wildcard and `inheritAud` rules and that a set that cannot be resolved fails the authorization request.
- **A firehose verifier.** `src/verify-firehose.ts` checks subscribeRepos frames the way a relay following sync 1.1 does: the commit CAR, the signature, rev order, `since`, `prevData`, the record blocks, `prev` on ops, the size limits, and the inductive check, which inverts each commit's ops on its MST and compares the root with `prevData`. `sync.verify` runs it on an account's whole history, and checks `#identity`, `#account` and that the PDS sends `requestCrawl` to the relay, now set as `PDS_CRAWLERS` on the Bluesky PDSes, labeled `ditto.services: relay`.
- **Every firehose read is verified.** After a scenario passes, the frames each of its subscriptions received for the accounts it made go through the firehose verifier, so every write suite that reads the firehose checks the commit chain too. `sync.firehose` checks `OutdatedCursor` with the clock.
- **More moderation service scenarios.** `admin.service` signs as Ozone's labeler with an `#atproto_label` key, now on the moderation service's DID, calls the other moderator methods, and checks that its tokens cannot use the admin-password methods or read taken-down and deactivated content through sync, and that a token without `lxm` or from the account itself is refused. `proxy.moderation` checks that `tools.ozone` calls go to the moderation service. `stub.serviceAuth` takes an `iss` and a null `lxm`, and a run service's `labelKey` signs as `#atproto_label`.
- **Rate limit scenarios.** `server.ratelimits` checks the reference's limits on `createSession`, `requestPasswordReset`, `requestAccountDelete` and repo writes, and the `RateLimit-*` headers. It needs `ratelimits` in the services and a run with the candidate's limits on, since the other scenarios would reach the limit for one address.
- **Key rotation and a separate report service.** `stub.rotateKey()` gives a run service a new key, and `admin.service` checks that the moderation service's new key works once it rotates and the old one stops working. Scenarios marked `alone` run after the others, one at a time and one target at a time. A `reports` run service at `reports.ditto.test` takes reports, and the Bluesky PDSes now send them there with `PDS_REPORT_SERVICE_*`, so `stubs.ozone` checks that a report reaches the report service and not the moderation service.
- **`--services` for `ditto ci`.** It adds run services to the ones the candidate file's `ditto.services` label lists, for a build set up with a service its candidate file cannot say, with the settings passed in `--env`.
- **AppView proxying.** `proxy.appview` checks that the `app.bsky` methods a client calls reach the AppView with service auth for each method, and that its errors come back unchanged.

### Changed
- **The Bluesky PDSes trust the run's CA**, and their AppView setting now points at a stub that answers. `ditto ci` needs `openssl` on the host.
- **The run's certificate is valid for 400 days**, so clock scenarios that move a PDS months ahead still trust it.
- **Upstream Cocoon's file** mounts the CA and sets `SSL_CERT_DIR`, uses the run's DNS server, and points `COCOON_RELAYS` at the relay and `COCOON_FALLBACK_PROXY` at the AppView, labeled `ditto.services: tls relay appview dns`.

## Version 0.2.10

### Added
- **Firehose cursors.** `sync.firehose` checks that a subscription without a cursor gets only events sequenced after it opened, in increasing order, and that a cursor of 0 replays from the oldest event without an error or `#info` frame first.
- **Racing account creation.** `server.accounts` sends two createAccounts at once for the same handle, and for the same email. One account is created, the other call is refused with 400, and the handle resolves to the account created. The Bluesky PDS answers the losing call with 500, recorded as known failures.
- **OAuth client checks.** `oauth.flow` checks that the metadata lists both `none` and `private_key_jwt` client authentication, that authorize with `prompt=none` and no signed-in session gives no code, and that an access token lives less than 30 minutes. The Bluesky PDS issues 1 hour tokens, recorded as a known failure.
- **Moving the clock.** A target can name a `clock` file, and scenarios marked `needs: ['clock']` move its time forward with `t.advanceClock(seconds)`. They run last, one at a time. `ditto ci` runs the Bluesky PDS with libfaketime (`ci/bluesky-clock.Dockerfile`) and a candidate, or its image, names its file with the `ditto.clock` label. ditto waits 100 ms after moving a clock, for a PDS that reads the file on a timer. Targets without one skip these scenarios.
- **Token and session lifetimes.** `oauth.lifetimes` checks that an expired access token is refused and refreshing replaces it, that a refresh token is refused after 2 weeks, and that a session ends after 2 weeks even when it keeps refreshing.
- `race(t, calls)` sends two calls at once and records the accepted one first, for scenarios about concurrent requests.

## Version 0.2.9

### Added
- **Granular OAuth scopes.** `oauth.scopes` signs in with one permission at a time and checks what it grants: `repo:` for one collection and with `action=create`, `rpc:` with a method and an audience, with `aud=*` and as `rpc:*` for one audience, through getServiceAuth, and `blob:image/*` through uploadBlob. `rpc:*?aud=*` and `rpc:` without an audience are invalid permissions and must grant nothing.
- **XRPC over HTTP.** `server.http` checks that a query called with POST and a procedure called with GET are refused, and compares `HEAD` on a query and a CORS preflight.
- **Record data model.** `repo.records` creates records at the edges of the record key syntax (512 characters, every allowed punctuation mark, `...`) and with `$bytes` and `$link` values, and refuses a float, a `$bytes` that is not base64 and a `$link` that is not a CID. The Bluesky PDS stores the last two as plain maps, recorded as known failures.
- **Racing writes.** `repo.writes` sends two writes at once on the same `swapCommit`, and two putRecords with `swapRecord: null` for the same rkey. Exactly one lands and the other is `InvalidSwap`.
- `t.http` takes `HEAD` and `OPTIONS`, and the OAuth client's `xrpc` takes a raw body.

### Changed
- **Scope errors are auth errors.** `ScopeMissingError`, `InsufficientScope` and `insufficient_scope` are not reported as undeclared error names.

## Version 0.2.8

### Added
- **KEM key scenarios.** `server.identity` checks that reserveKemKey gives the same key for the same DID and a new one otherwise, and that submitPlcOperation refuses an operation that drops or replaces the account's `#atproto_kem` key. `migration.account` moves an account in with a PLC operation that leaves the key out, as a tool that builds its own operation does, and waits up to 90 s for the PDS's spaces migration to publish it once the account is activated. It is skipped while the PDS reports the migration has not started.

### Changed
- **The spaces migration starts at once in `ditto ci`.** The reference, the partner and the built-in candidates start it with no random delay (`PDS_SPACES_MIGRATION_JITTER_WINDOW_MS: '0'`, `COCOON_SPACES_MIGRATION_JITTER_WINDOW: 0s`).

## Version 0.2.7

### Added
- **createAccount with a token signed by the DID's own key.** `migration.account` sends createAccount for an existing DID with a token signed by that DID's key, as a self-hosted DID or another PDS would, next to the existing getServiceAuth ones: accepted and left deactivated, and refused when signed by another key or made for another method or service.

## Version 0.2.6

### Added
- **Stub services.** `ditto ci` starts a stubs service beside the PDSes, and `t.stub()` gives a scenario a service with its own `did:plc` that records every call and answers what the scenario sets. Scenarios that need one are marked `needs: ['stubs']`.
- **`ditto ci --env KEY=VALUE`.** Sets environment variables on the candidate, for a fork's own settings, without a candidate file of its own.
- **`space.access` suite.** Who gets a space credential under each policy, with a stub as the managing app of a managed space and another as a client app signing attestations.
- **`space.sync` suite.** Reading a space with a space credential, the writer set, MACs over commits and records, the oplog and getRepo archives, notify registrations to a stub syncer, and notifyRepoUpdate, each case both with a token from getServiceAuth and with one signed by the writer's key.
- **Stub signing keys.** A stub's DID now has an `#atproto` key that scenarios can sign with, through `stub.serviceAuth(aud, lxm)`.
- **`space.manage` suite.** Creating, reading, changing and deleting permissioned spaces, their policies and their members.
- **`space.records` suite.** Records in permissioned spaces, the 0.4.600 beta: every write method, the refusals the reference gives, validation and listing.
- **`proxy.service` suite.** `atproto-proxy` calls to a stub: the request and its service auth token, the service's errors, and refused headers.

### Changed
- **Reference PDS 0.4.600.** The reference, the partner and the built-in Bluesky candidate run `ghcr.io/bluesky-social/pds:0.4.600` (`@atproto/pds` 0.6.0), which adds permissioned spaces. Its DID documents for new accounts carry a second key, `#atproto_kem`, and getBlob of an unknown CID answers `BlobNotFound`.
- **Reference sign-in.** The sign-in step sends `identifier`, which 0.4.600's sign-in API takes in place of `username`.
- **Auth errors need no declaration.** Names from the auth layer, such as `BadJwtAudience`, `BadJwtSignature` and the space credential errors `BadSpaceSignature`, `BadSpaceAudience` and `InvalidCredential`, are no longer reported as undeclared. Any method that takes a service token or a space credential can answer them, and no lexicon lists them.
- **Lexicons.** `@atproto/api` 0.32.11 and `@atproto/lexicon` 0.7.23, which include the `com.atproto.space.*`, `memberspace`, `managedspace` and `personalspace` lexicons and `com.atproto.server.reserveKemKey`.

### Fixed
- **Account names over 8 characters no longer collide.** A handle keeps only 8 characters of the name, so two names that started with the same 8 got the same handle. A longer name now keeps its first 5 and 3 from a hash of the whole name. Names of 8 or fewer are unchanged.
- **Made-up methods under `com.example.`** are no longer reported as missing from the lexicons.
- **Keys in DID documents are compared by position.** Each PDS makes its own keys, so `publicKeyMultibase` values are numbered like DIDs and CIDs and no longer show as differences.

## Version 0.2.5

### Added
- **`t.skip(reason)`.** A scenario can stop and report itself as skipped on one PDS, with the reason shown in the report and in JUnit. When the PDS a run compares with skips, the others show a note in place of a comparison.
- **listRepos limit scenario.** At a limit of 1, listRepos answers one repo and a cursor, and the next page answers a different repo. The paging scenario asked for 100 at a time, so a PDS that ignored the limit and gave no cursor passed it.
- **getRepo since scenario.** The CAR since a commit holds the latest commit and leaves out the commit it names, and the CAR since the latest commit holds no blocks.
- **Blob scenarios.** A PNG uploaded as `application/octet-stream` is answered and served as `image/png`, with `X-Content-Type-Options: nosniff` and a sandboxed `Content-Security-Policy`. uploadBlob refuses a blob one byte over the `blobUploadLimit` from describeServer with 413 `PayloadTooLarge`. A limit over 32 MB, or none, skips the scenario. ditto's Cocoon candidate sets `COCOON_BLOB_UPLOAD_LIMIT` to 5 MB, the limit of the reference container.
- **Migration scenario.** A second createAccount for the moving DID, once importRepo has run, is refused and leaves the imported repo as it was.

## Version 0.2.4

### Added
- **Record validation scenarios.** createRecord fills in a missing `$type` from the collection and validates a post with a link facet. It refuses a profile at a record key other than `self`, and putRecord refuses a record that fails its lexicon. applyWrites answers the `validationStatus` of each write, `valid` for a known lexicon and `unknown` for one the PDS does not have.
- **Record key syntax scenarios.** createRecord accepts every character a record key allows (letters, digits and `_ ~ . : -`), `...`, and a key of 512 characters. It refuses `.`, `..`, a key of 513 characters, and keys with a slash, a hash, a percent sign or a letter outside ASCII.
- **Migration scenarios.** The new PDS refuses a write before the account is activated, with `AccountDeactivated`, and importRepo still works after it. The PDS an account moved out of refuses its writes. The firehose sends no commit for a moved-in account until an `#account` event says it is active. Deleting the account left on the old PDS leaves the DID in the PLC directory and the repo on the new PDS as they were.

## Version 0.2.3

### Added
- **Admin account scenarios.** getAccountInfos leaves out a DID the PDS does not hold. updateAccountEmail clears the email confirmation and refuses an address another account holds. updateAccountPassword ends the sessions made with the old password. deleteAccount of a DID the PDS does not hold succeeds, and deleteAccount refuses a user's own token.
- **Invite scenarios.** createAccount refuses a code that does not exist and a code with no uses left, with `InvalidInviteCode`, also on a PDS that does not require invites. getInviteCodes lists the account that used a code, with `available` still the use count the code was made with, as the Bluesky PDS reports it. getAccountInfo shows the code an account signed up with as `invitedBy`.
- **Record takedown scenarios.** A taken-down record is left out of listRecords while sync.getRecord still serves it. Lifting the takedown serves the record again, and deleting the record clears its takedown, so a new record at the same path is served. getSubjectStatus of a record the PDS does not hold answers `NotFound`.
- **Blob takedown scenarios.** A taken-down blob is refused on upload and still listed by listBlobs. Lifting the takedown serves the blob again. A record cannot use a taken-down blob, the Bluesky PDS answers `BlobNotFound`. getSubjectStatus of a blob the account does not hold answers `NotFound`.
- **Session scenarios.** createSession answers a wrong password and an unknown identifier with the same status and error name, so a caller cannot tell which accounts exist.

### Changed
- **More checks in two existing scenarios.** After an admin deleteAccount, getRepo and getLatestCommit must answer `RepoNotFound`. After resetPassword, the old refresh token must be refused.
- **A known failure for the Bluesky PDS.** It answers 500 for an address another account holds in admin updateAccountEmail, so `ci/bluesky.ditto.yml` lists it.

## Version 0.2.2

### Fixed
- **A `fail` entry no longer covers drift.** A scenario that fails only on an undeclared error name, or any other drift, showed as `xfail` under a `fail` entry, so a fixed scenario never showed up for removal. It now shows as `xpass` with its drift listed. Change such entries to `differs`, or remove them.

### Changed
- **Drift on an error name says when the method declares none.** The detail reads "X is not declared by <method>, which declares no error names." in place of "Declared: none." A method with an errors list still lists them. The start of the message is unchanged, so `match` patterns ending in `*` still match.

## Version 0.2.1

### Added
- **The `server.handles` suite.** 39 scenarios for handles on a PDS's handle domains: the handles createAccount and updateHandle accept and refuse (syntax, length, disallowed TLDs, other domains, reserved names), resolveHandle, `/.well-known/atproto-did` before and after a handle change, and the `/tls-check` endpoint that on-demand TLS asks.

## Version 0.2.0

Scenarios are judged against the spec. Before, a PDS was judged by how it differed from the Bluesky reference PDS, so the reference's answers counted as correct even where they break the spec. Now every target is judged on its own, by each scenario's checks and the lexicons, and a comparison with another PDS is optional and reported apart.

### Changed
- **The spec verdict.** A target fails a scenario when a check in it does not hold, it crashes, or a response does not validate against its lexicon. An error name the lexicon does not declare is drift. Differences from another PDS are no longer failures.
- **`ditto ci` starts no reference PDS by default.** The network has the candidate, a Bluesky PDS as the partner for migration, PLC and Mailpit. `--compare bluesky` adds a second Bluesky PDS to compare with.
- **`.ditto.yml` statuses.** `fail` covers the spec verdict only, and `differs` covers differences and drift, never a spec failure. A `fail` entry that covered a difference from the reference now shows as `xpass` and fails the run. Remove it, or change it to `differs`.
- **The Bluesky PDS is judged too.** Its known failures, formerly the `quirk` option on three scenarios, are in `ci/bluesky.ditto.yml`, applied to any target whose `implementation` is `bluesky`.
- **Targets files.** `reference` is now `compare`, and optional. A file that names a `reference` is read as `compare`, with a notice. A target can say `"implementation": "bluesky"`.
- **Atmosfera sandboxes.** Every PDS is a target. A run compares only with `--compare <name>`.
- **`--candidate` is now `--target`.** The old name still works.
- **JSON output.** `results[].candidates` is now `results[].targets`, each with an optional `comparison`, and `broken` and `quirk` are gone. The top level has `targets` and `compareWith`.
- **JUnit output.** One test suite per target. Differences go in the output, and count as failures only with `--fail-on-differences`.
- **`--write-expectations`** adds entries for spec failures only.

### Added
- **`--compare <name>`** compares every other target with this one, call by call, and reports each one as the same or differs.
- **`--fail-on-differences`** fails the run on a difference from the compared target.

### Removed
- **The `quirk` scenario option** and the "disagrees with the reference" verdict. A check the Bluesky PDS fails is a spec failure on the Bluesky PDS.

## Version 0.1.0

The first release, tagged from the state of `main` on 2026-11-29.

### Added
- **`ditto ci`** starts a throwaway network with the Bluesky reference PDS, a partner PDS, a PLC directory, Mailpit and the candidate, runs every scenario and removes the network.
- **`ditto run`** tests PDSes that are already running, named in a targets file or an Atmosfera sandbox.
- **Suites** for accounts and sessions, identity, email flows, records and blobs, sync and the firehose, admin, account migration and OAuth.
- **Known results** in the candidate's own `.ditto.yml`, carried in its image, with `fail`, `differs` and `skip` entries.
- **JUnit output** with `--junit`, and JSON with `--json`.
