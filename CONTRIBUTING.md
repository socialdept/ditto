# Contributing

Contributions are **welcome** and will be fully **credited**.

ditto's first suites were written in one go, over a weekend. They cover the paths an app takes every day, and they almost certainly miss the odd ones. The odd ones are where implementations disagree, so they are the most useful thing you can add.

## Weird scenarios wanted

If you have ever hit a PDS behaving strangely, that is a scenario. So is anything you suspect two implementations would answer differently. We especially want:

- **Edge cases of input.** Empty bodies, the wrong content type, unknown parameters, a parameter given twice, values at exactly the limit and one past it, record keys with unusual characters, handles in mixed case or with a trailing dot.
- **Data the spec forbids or barely mentions.** Floats in a record, `$bytes` and `$link` in odd places, deeply nested records, datetimes in formats that almost parse.
- **Order and timing.** Two writes racing on the same `swapCommit`, two accounts claiming one handle at once, a firehose cursor from far in the past, a client that reads the firehose slowly.
- **Account states.** Every call made by an account that is deactivated, taken down, deleted, or halfway through a migration.
- **Things a real network does.** Service proxying with `atproto-proxy`, labeler headers, `did:web` accounts, a PLC entry that changes under a live session.
- **Places implementations disagree.** When two PDSes answer the same call differently, the spec may say which is right, or may say nothing. Either is worth a scenario or an issue.

These areas have no scenarios at all yet:

| Area | Examples |
| --- | --- |
| Service proxying | Calls with `atproto-proxy` to an AppView or another service, and a proxy header naming an unknown service. |
| Firehose limits | `OutdatedCursor`, a consumer too slow to keep up, `#info` frames. |
| OAuth clients | Confidential clients with `private_key_jwt`, granular permission scopes (`repo:`, `rpc:`, `blob:`), token expiry, `prompt` values. |
| HTTP itself | A procedure called with GET, a query called with POST, `HEAD` requests, CORS headers. |
| Records | Floats, oversized records, unusual record keys. |
| Concurrency | Racing writes, racing account creation. |

A scenario's checks judge every PDS, the Bluesky PDS included, so each check has to come from the spec, a lexicon or an RFC the spec relies on. When the spec is silent, leave it to `--compare`. See [Writing scenarios](docs/scenarios/writing.md).

## Reporting a difference without a scenario

A difference you have seen but cannot write up as a scenario is still worth an issue. Include the calls made, what each PDS answered, and which implementations and versions they were.

## Before submitting a pull request

- **Run the scenario against more than one PDS.** `bun src/cli.ts ci cocoon --compare bluesky --grep '<title>'` runs it on Cocoon and the Bluesky PDS on a fresh network. A check that every PDS fails is more likely wrong than they are, so check it against the spec.
- **Keep checks to what the spec requires.** A status code the spec gives is a check. The exact error name is a check only when the lexicon declares it.
- **One scenario, one behavior.** A scenario title says what happens, such as "createSession refuses a wrong password".
- **Mark what it needs.** Scenarios that use admin auth, the PLC directory, email, OAuth or the partner say so with `needs`, so targets without them skip instead of failing.
- **Run the checks:**

  ```sh
  bun test
  bun run typecheck
  ```

- **Update the docs** when a change adds an option, a `.ditto.yml` key or a suite.

## A new PDS

Adding a candidate takes a compose file in `ci/candidates/` that ditto can start, and, when its sign-in pages differ from the Bluesky PDS's, the [OAuth sign-in](docs/expectations/oauth-sign-in.md) steps for it. Its known results belong in the PDS's own `.ditto.yml`, not in this repo.

## Etiquette

This project is open source, and the maintainers give their free time to build and maintain it. Please be considerate when raising issues or presenting pull requests. It is the maintainers' duty to keep every submission to the quality the project needs, so respect their decision if a submission is not used.
