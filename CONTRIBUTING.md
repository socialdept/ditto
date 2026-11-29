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
- **Places the reference itself is strange.** If the reference answers something odd, a scenario with a `quirk` records it, so candidates are not blamed for differing.

These areas have no scenarios at all yet:

| Area | Examples |
| --- | --- |
| Service proxying | Calls with `atproto-proxy` to an AppView or another service, and a proxy header naming an unknown service. |
| Firehose limits | `OutdatedCursor`, a consumer too slow to keep up, `#info` frames. |
| OAuth clients | Confidential clients with `private_key_jwt`, granular permission scopes (`repo:`, `rpc:`, `blob:`), token expiry, `prompt` values. |
| HTTP itself | A procedure called with GET, a query called with POST, `HEAD` requests, CORS headers. |
| Records | Floats, oversized records, unusual record keys. |
| Concurrency | Racing writes, racing account creation. |

You do not need to know the right answer. The reference decides it. A scenario says what is called and what the protocol clearly requires, and the comparison finds everything else. See [Writing scenarios](docs/scenarios/writing.md).

## Reporting a difference without a scenario

A difference you have seen but cannot write up as a scenario is still worth an issue. Include the calls made, what each PDS answered, and which implementations and versions they were.

## Before submitting a pull request

- **Run the scenario against the reference.** A scenario the reference fails is marked as disagreeing with it, and is wrong as written. `bun src/cli.ts ci cocoon --grep '<title>'` runs it on a fresh network.
- **Keep expectations to what the protocol requires.** A status code is an expectation. The exact error name the reference picked is left to the comparison, unless the lexicon declares it.
- **One scenario, one behavior.** A scenario title says what happens, such as "createSession refuses a wrong password".
- **Mark what it needs.** Scenarios that use admin auth, the PLC directory, email, OAuth or the partner say so with `needs`, so targets without them skip instead of failing.
- **Run the checks:**

  ```sh
  bun test
  bun run typecheck
  ```

- **Update the docs** when a change adds an option, a `.ditto.yml` key or a suite.

## A new PDS

Adding a candidate takes a compose file in `ci/candidates/` that ditto can start, and, when its sign-in pages differ from the reference's, the [OAuth sign-in](docs/expectations/oauth-sign-in.md) steps for it. Its known results belong in the PDS's own `.ditto.yml`, not in this repo.

## Etiquette

This project is open source, and the maintainers give their free time to build and maintain it. Please be considerate when raising issues or presenting pull requests. It is the maintainers' duty to keep every submission to the quality the project needs, so respect their decision if a submission is not used.
