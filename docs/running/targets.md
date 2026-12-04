# PDSes you already run

Write a targets file (see [`targets.example.json`](../../targets.example.json)) naming each PDS, then:

```sh
bun src/cli.ts run --targets targets.json
```

Every target except the partner is judged against the spec. `compare` names a target to compare the others with, call by call, and `partner` names the PDS on the other end in [migration](../scenarios/partner.md). Both are optional. A file from before 0.2 that names a `reference` is read as `compare`. Each target takes:

| Key | Meaning |
| --- | --- |
| `name`, `url` | The target's name in the report and where it answers. |
| `handleDomain` | The domain new handles go under, without a leading dot. |
| `publicHost` | The host the PDS names itself by, in its DID document and PLC entries, when it differs from the URL's. |
| `adminPassword` | For the admin scenarios. Without it they are skipped. |
| `plc` | The PLC directory, needed by the identity, sync and migration checks. |
| `mail` | The API base URL of the mail catcher it sends to. Without it, the scenarios that read an emailed code are skipped. |
| `stubs` | The stub service's control address, for scenarios marked `needs: ['stubs']`. `ditto ci` sets it. Its stubs answer at `stubs.ditto.test`, so a PDS outside that network cannot reach them. |
| `clock` | A file the PDS reads its clock offset from, as ditto's run sees it, for scenarios marked `needs: ['clock']`. ditto writes `+<seconds>` to it. `ditto ci` sets it. See [Moving the clock](ci.md#moving-the-clock). |
| `services` | The run services the PDS is set up with, such as `["tls", "appview", "dns", "relay"]`, for scenarios marked `needs: ['tls']`, `['appview']`, `['dns']` and so on. `ditto ci` sets it from the `ditto.services` label. See [Run services and https](ci.md#run-services-and-https). |
| `mailKind` | Which kind of mail catcher that is: `mailpit` (the default), `mailhog`, or `atmosfera`. |
| `implementation` | `bluesky` for the Bluesky PDS. ditto then signs in through its OAuth pages and applies its known results, from [`ci/bluesky.ditto.yml`](../../ci/bluesky.ditto.yml), unless `expectations` names another file. |
| `expectations` | The target's [.ditto.yml](../expectations/ditto-yml.md), as a path relative to the targets file. |
