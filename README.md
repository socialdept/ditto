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

ditto needs Bun. Install the dependencies with `bun install`.

Against an [Atmosfera](https://github.com/socialdept/atmosfera) sandbox, which runs every PDS on one Docker network:

```sh
bun src/cli.ts run --atmos bench
```

This reads the sandbox's PDSes and admin password, then runs ditto again in a container on the sandbox's network, where each PDS answers at `http://<name>:3000`. The reference is the sandbox's first reference PDS, and every other PDS is a candidate.

Against any PDSes ditto can reach, write a targets file (see `targets.example.json`):

```sh
bun src/cli.ts run --targets targets.json
```

Options:

| Option | Meaning |
| --- | --- |
| `--candidate <name>` | Compare only this candidate. Repeatable. |
| `--suite <prefix>` | Only suites whose name starts with this, such as `server.sessions`. |
| `--grep <text>` | Only scenarios whose title contains this. |
| `--kind happy\|sad` | Only happy paths or only sad paths. |
| `--json <file>` | Write the full results, every normalized call included. |
| `--verbose` | Show notes as well as drift and failures. |

`bun src/cli.ts list` lists the scenarios. The run exits with 1 when any candidate fails or any scenario disagrees with the reference.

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
- `t.ok`, `t.fails(res, status, error?)` and `t.check` state expectations. A failed one stops the scenario.
- `t.handle`, `t.email` and `t.password` give names unique to the run that are the same on every target, so they line up in the diff.
- `t.createAccount(name)` creates an account and returns its session.
- `t.admin()` gives admin auth for `com.atproto.admin.*` calls. Mark such a scenario with `{ needs: ['admin'] }`.
- Pass `ignore: ['contact']` on a call for body paths that may differ by configuration.

Keep expectations to what the protocol requires, and let the comparison catch everything else. A status code is an expectation. The exact error name the reference picked is left to the comparison, unless the lexicon declares it.

## Tests

`bun test` runs ditto's own tests for the normalizer and the comparison.
