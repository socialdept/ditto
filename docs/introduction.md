# Introduction

ditto runs scenarios against a PDS and judges its answers against the AT Protocol spec. Each scenario covers one behavior, as a happy path or a sad path, and states what the protocol expects of it. ditto can also compare a PDS with another one, such as the Bluesky PDS, call by call.

> [!IMPORTANT]
> ditto is a young project and changes quickly. Its scenarios do not cover the whole AT Protocol spec yet, so treat a result as a lead to check against the spec. A release can change how scenarios are judged and break an existing setup. Pin a release and read the [changelog](../CHANGELOG.md) before you upgrade.

The spec is the source of truth. No implementation's answers count as correct, the Bluesky PDS's included, which is judged like any other. See [How a run judges a PDS](getting-started/how-a-run-judges.md).

- **Judged against the spec.** Every scenario's own checks, plus the lexicons (`@atproto/lexicon`) and repository and proof checks (`@atproto/repo`).
- **A throwaway network per run.** `ditto ci` starts the PDS under test, a partner PDS, a PLC directory and a mail catcher, and removes them all afterwards. It needs only Docker.
- **Compared with another PDS when asked.** With `--compare`, transcripts are normalized (DIDs, CIDs, tokens, times) and diffed call by call, and every difference is reported next to the spec verdict.
- **Known results live with the PDS.** A `.ditto.yml` in the PDS's own image records known failures, deliberate differences and skipped scenarios, so the expectations match the build.
- **Suites across the protocol.** Accounts and sessions, identity, email flows, records and blobs, sync and the firehose, admin, account migration and OAuth.

> [!TIP]
> The first suites were written in one go, and they surely miss strange cases where implementations disagree. If you know one, it is the most welcome contribution there is. See [Contributing](../CONTRIBUTING.md) for the areas with no scenarios yet.

## A first look

Test a candidate on a throwaway network, here a fork's build of Cocoon:

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
```

Compare it with the Bluesky PDS as well, call by call:

```sh
bun src/cli.ts ci cocoon --image my-pds-build --compare bluesky
```

A PDS records what it knows about itself in its `.ditto.yml`:

```yaml
expectations:
  - scenario: repo.blobs.*
    status: skip
    reason: Blob storage is tested in its own suite.
```

A scenario is a few calls and the expectations the protocol sets:

```ts
sad('createSession refuses a wrong password', async (t) => {
  const s = await t.createAccount('wrongpw')
  t.fails(await t.procedure('com.atproto.server.createSession', { body: { identifier: s.handle, password: 'wrong' } }), 401)
})
```

## Documentation

Start with [Installation](getting-started/installation.md), then [How a run judges a PDS](getting-started/how-a-run-judges.md). The docs are grouped by area, and each group has an index of its own:

- **[Getting started](getting-started/README.md)**: [Installation](getting-started/installation.md), [How a run judges a PDS](getting-started/how-a-run-judges.md)
- **[Running ditto](running/README.md)**: [A throwaway network](running/ci.md), [PDSes you already run](running/targets.md), [An Atmosfera sandbox](running/atmosfera.md), [Options](running/options.md), [Benchmarks](running/bench.md)
- **[Known results](expectations/README.md)**: [The .ditto.yml file](expectations/ditto-yml.md), [Email codes](expectations/mail-codes.md), [OAuth sign-in](expectations/oauth-sign-in.md)
- **[Scenarios](scenarios/README.md)**: [Suites](scenarios/suites.md), [Writing scenarios](scenarios/writing.md), [The partner PDS](scenarios/partner.md)
