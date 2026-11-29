# A throwaway network

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
```

This starts a network of its own: the reference PDS, a second reference PDS as the [partner](../scenarios/partner.md), a PLC directory, a [Mailpit](https://mailpit.axllent.org) mail catcher and the candidate. It waits until every service is healthy, runs the scenarios in a container on that network, and removes it all, containers, volumes and network, however the run ends. Each run has its own project name and fresh secrets, keeps no data and publishes no ports, so runs never clash. A failed run writes every service's log to `reports/<project>.log`.

## The candidate

The candidate is a built-in name (`cocoon`) or the path of a compose file that adds one service named `candidate`, listening on `:3000`. [`ci/candidates/cocoon.yml`](../../ci/candidates/cocoon.yml) is the example to copy. Labels on the service say the rest:

| Label | Meaning |
| --- | --- |
| `ditto.handle-domain` | The domain new handles go under. Required. |
| `ditto.name` | The candidate's name in the report. Default: the file's name. |
| `ditto.public-host` | The host the candidate names itself by. Default `candidate.ditto.test`. |
| `ditto.expectations` | Where the image keeps its `.ditto.yml`. Default `/.ditto.yml`. |

The candidate gets the admin password from `DITTO_ADMIN_PASSWORD`, the PLC directory at `http://plc:2582` and SMTP at `mailpit:1025`. Everything speaks plain HTTP by container name.

An image without a `.ditto.yml` of its own can get one from the candidate file, as a compose config mounted into the container with `ditto.expectations` naming it. `cocoon.yml` does this for upstream Cocoon, only while its default image runs (`DITTO_DEFAULT_IMAGE` is set then), so a fork's build passed with `--image` is read from its own file.

## Options

| Option | Meaning |
| --- | --- |
| `--image <image>` | The candidate image to test, such as a fork's build. Sets `DITTO_CANDIDATE_IMAGE` for the compose file. |
| `--logs <file>` | Where a failed run writes the service logs. |
| `--keep` | Leave the network running after the run, to look into it. |

Every other [option](options.md) works here too.

## In GitHub Actions

[`ci/github-actions.example.yml`](../../ci/github-actions.example.yml) runs it on every push of a PDS repo.
