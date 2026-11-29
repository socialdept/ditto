# PDSes you already run

Write a targets file (see [`targets.example.json`](../../targets.example.json)) naming each PDS, then:

```sh
bun src/cli.ts run --targets targets.json
```

`reference` names the target whose answers count as correct, and `partner` a second reference PDS for [migration](../scenarios/partner.md). Each target takes:

| Key | Meaning |
| --- | --- |
| `name`, `url` | The target's name in the report and where it answers. |
| `handleDomain` | The domain new handles go under, without a leading dot. |
| `publicHost` | The host the PDS names itself by, in its DID document and PLC entries, when it differs from the URL's. |
| `adminPassword` | For the admin scenarios. Without it they are skipped. |
| `plc` | The PLC directory, needed by the identity, sync and migration checks. |
| `mail` | The API base URL of the mail catcher it sends to. Without it, the scenarios that read an emailed code are skipped. |
| `mailKind` | Which kind of mail catcher that is: `mailpit` (the default), `mailhog`, or `atmosfera`. |
| `expectations` | The target's [.ditto.yml](../expectations/ditto-yml.md), as a path relative to the targets file. |
