# An Atmosfera sandbox

With Atmosfera, a tool that runs local AT Protocol networks as sandboxes:

```sh
bun src/cli.ts run --atmos bench
```

This reads the sandbox's PDSes and admin password, then runs ditto again in a container on the sandbox's network, where each PDS answers at `http://<name>:3000`. The reference is the sandbox's first reference PDS, a second reference PDS is the [partner](../scenarios/partner.md), and every other PDS is a candidate. Migration needs the partner's `preferences` setting on.

ditto reads each candidate's [.ditto.yml](../expectations/ditto-yml.md) from its running container.
