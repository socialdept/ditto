# Introduction

ditto runs the same scenarios against the reference PDS and another PDS, and reports every place the other one answers differently. Each scenario covers one behavior, as a happy path or a sad path, and every call it makes is recorded on both servers and compared.

> [!IMPORTANT]
> ditto is a young project and changes quickly. Its scenarios do not cover the whole AT Protocol spec yet, so treat a result as a lead to check against the spec. A release can change how scenarios are judged and break an existing setup. Pin a release and read the [changelog](../CHANGELOG.md) before you upgrade.

The reference PDS is the source of truth. A scenario states what the protocol expects, and it runs on the reference first. When the reference disagrees with a scenario, the scenario is wrong and the run says so.

- **Judged by the reference's own rules.** Responses are checked with the lexicons and libraries the reference implementation publishes (`@atproto/api`, `@atproto/lexicon`, `@atproto/repo`).
- **A throwaway network per run.** `ditto ci` starts the reference, a partner PDS, a PLC directory, a mail catcher and the candidate, and removes them all afterwards. It needs only Docker.
- **Every call compared.** Transcripts are normalized (DIDs, CIDs, tokens, times) and diffed call by call, with fail, drift and note findings.
- **Known results live with the PDS.** A `.ditto.yml` in the PDS's own image records known failures, deliberate differences and skipped scenarios, so the expectations match the build.
- **Suites across the protocol.** Accounts and sessions, identity, email flows, records and blobs, sync and the firehose, admin, account migration and OAuth.

> [!TIP]
> The first suites were written in one go, and they surely miss strange cases where implementations disagree. If you know one, it is the most welcome contribution there is. See [Contributing](../CONTRIBUTING.md) for the areas with no scenarios yet.

## A first look

Test a candidate on a throwaway network, here a fork's build of Cocoon:

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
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

Start with [Installation](getting-started/installation.md), then [How a run judges a candidate](getting-started/how-a-run-judges.md). The docs are grouped by area, and each group has an index of its own:

- **[Getting started](getting-started/README.md)**: [Installation](getting-started/installation.md), [How a run judges a candidate](getting-started/how-a-run-judges.md)
- **[Running ditto](running/README.md)**: [A throwaway network](running/ci.md), [PDSes you already run](running/targets.md), [An Atmosfera sandbox](running/atmosfera.md), [Options](running/options.md)
- **[Known results](expectations/README.md)**: [The .ditto.yml file](expectations/ditto-yml.md), [Email codes](expectations/mail-codes.md), [OAuth sign-in](expectations/oauth-sign-in.md)
- **[Scenarios](scenarios/README.md)**: [Suites](scenarios/suites.md), [Writing scenarios](scenarios/writing.md), [The partner PDS](scenarios/partner.md)
