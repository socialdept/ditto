# ditto

ditto runs the same scenarios against the reference PDS and another PDS, and reports every place the other one answers differently. Each scenario covers one behavior, as a happy path or a sad path. Every call it makes is recorded on both servers, normalized and compared, and responses are judged with the reference implementation's own lexicons and libraries. A PDS keeps its known results in a `.ditto.yml` that its image carries. To learn all about it, head over to [the documentation](https://socialde.pt/docs/ditto).

> [!IMPORTANT]
> ditto is a young project and changes quickly. Its scenarios do not cover the whole AT Protocol spec yet, so treat a result as a lead to check against the spec. A release can change how scenarios are judged and break an existing setup. Pin a release and read the [changelog](CHANGELOG.md) before you upgrade.

Here are a few short examples of what you can do.

Test a PDS image on a throwaway network with the reference PDS, a partner, a PLC directory and a mail catcher. It needs only Docker:

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
```

Run against PDSes you already have, named in a targets file:

```sh
bun src/cli.ts run --targets targets.json --suite server.sessions
```

Record known failures and deliberate differences in the PDS's own `.ditto.yml`:

```yaml
expectations:
  - scenario: repo.records.create-record-refuses-a-post-that-fails-its-lexicon
    status: fail
    reason: Record validation is not built yet.
```

Write a scenario as a few calls and what the protocol expects of them:

```ts
sad('createSession refuses a wrong password', async (t) => {
  const s = await t.createAccount('wrongpw')
  t.fails(await t.procedure('com.atproto.server.createSession', { body: { identifier: s.handle, password: 'wrong' } }), 401)
})
```

## Documentation

You'll find the documentation on [https://socialde.pt/docs/ditto](https://socialde.pt/docs/ditto).

Find yourself stuck using ditto? Found a bug? Do you have general questions or suggestions for improving it? Feel free to [create an issue on GitHub](https://github.com/socialdept/ditto/issues).

## Testing

```sh
bun test
bun run typecheck
```

## Contributing

The first suites were written in one go, and they surely miss the strange cases where implementations disagree. Those are the most welcome contribution. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The MIT License (MIT). Please see [LICENSE](LICENSE) for more information.
