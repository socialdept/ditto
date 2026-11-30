# An Atmosfera sandbox

With Atmosfera, a tool that runs local AT Protocol networks as sandboxes:

```sh
bun src/cli.ts run --atmos bench
```

This reads the sandbox's PDSes and admin password, then runs ditto again in a container on the sandbox's network, where each PDS answers at `http://<name>:3000`. Every PDS is a target. Those of the sandbox's reference flavor run the Bluesky PDS and get its known results, and the second of them is the [partner](../scenarios/partner.md). Add `--compare <name>` to compare the others with one of them. Migration needs the partner's `preferences` setting on.

ditto reads each other PDS's [.ditto.yml](../expectations/ditto-yml.md) from its running container.
