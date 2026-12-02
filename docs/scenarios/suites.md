# Suites

Each suite is one file under `suites/`. `bun src/cli.ts list` lists every scenario id, and `--suite <prefix>` runs only some.

| Suite | Covers |
| --- | --- |
| `server.accounts`, `server.sessions` | Account creation, sign-in, refresh, sign-out, describeServer. |
| `server.identity` | Service-auth tokens, checked against the DID's key, and handle resolution and changes. |
| `server.handles` | Handles on the PDS's handle domains: which ones sign-up and handle changes accept or refuse, resolveHandle, `/.well-known/atproto-did` and `/tls-check`. |
| `proxy.service` | `atproto-proxy` to a stub service: the call, its body and the service auth token reach the service, the service's errors reach the caller, and missing services and malformed headers are refused. |
| `space.records` | Records in permissioned spaces (the 0.4.600 beta): createRecord, putRecord, deleteRecord, applyWrites and clearRecords on the caller's own repo in a space, writes to another account's repo, writes before a space exists and after it is deleted, validation, getRecord and listRecords paging. |
| `server.lifecycle` | App passwords, checkAccountStatus, deactivation and activation. |
| `server.email` | Email confirmation, password reset, email change, account deletion and PLC operation signing, each with the emailed code and with a wrong one. Email sign-in codes. |
| `repo.records`, `repo.writes`, `repo.blobs` | Record reads and writes, applyWrites, swaps, validation, blobs, the type getBlob serves and the upload limit. |
| `sync.repo` | getRepo CARs, in full and since a revision, and getRecord proofs, verified with `@atproto/repo`, plus getBlocks, getLatestCommit, getRepoStatus, listRepos with its limit and cursor. |
| `sync.firehose` | subscribeRepos events after account creation, writes, applyWrites and takedowns, signed commits, the since chain, cursor replay, FutureCursor. |
| `admin.accounts`, `admin.moderation`, `admin.invites` | Admin account changes, repo, record and blob takedowns, invite codes. |
| `migration.account` | Moving an account in from another PDS and out to one, in the order [PDS MOOver](https://pdsmoover.com) uses: service auth, createAccount with the existing DID, a new session, importRepo, every blob from listBlobs with a listMissingBlobs catch-up, preferences, the PLC update with the user's own rotation key first, activate and deactivate. Then a write on the new PDS, verified against the DID's new key. An interrupted move that resumes and catches the repo up with `getRepo` since the new PDS's revision. A move back to a PDS the account left, listMissingBlobs paging, a deactivated account serving blobs to its owner, describeRepo of a taken-down repo, and rotation key changes that keep the rest of the identity or drop the PDS's key. Writes refused before activation and on the PDS the account left, the firehose holding a moved-in account back until it is active, and deleting the old account without touching the moved one. Refusals of a second createAccount once the repo is imported, of a wrong password on a half-moved account, and of createAccount without service auth or with a token for another method or service. |
| `oauth.flow` | OAuth as an app signs in ([sign-in](../expectations/oauth-sign-in.md)), with the outline of PDS MOOver's OAuth tests: the metadata, PAR, signing in and consenting, the token exchange, and XRPC calls with the DPoP-bound token. Refresh rotation, revocation, a refused consent, and a session limited to the `atproto` scope. Refusals of a wrong PKCE verifier, a reused code, PAR without a nonce, PKCE or with the plain method, a redirect URI the client does not list, and DPoP proofs that are replayed or come from another key. |
