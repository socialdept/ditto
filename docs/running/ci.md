# A throwaway network

```sh
bun src/cli.ts ci cocoon --image my-pds-build --junit reports/ditto.xml
```

This starts a network of its own: the candidate, a Bluesky PDS as the [partner](../scenarios/partner.md), a PLC directory, a [Mailpit](https://mailpit.axllent.org) mail catcher and the stub services scenarios start with `t.stub()`. With `--compare bluesky`, a second Bluesky PDS starts as well, and the candidate is compared with it. It waits until every service is healthy, runs the scenarios in a container on that network, and removes it all, containers, volumes and network, however the run ends. Each run has its own project name and fresh secrets, keeps no data and publishes no ports, so runs never clash. A failed run writes every service's log to `reports/<project>.log`.

## The candidate

The candidate is a built-in name (`cocoon` or `bluesky`) or the path of a compose file that adds one service named `candidate`, listening on `:3000`. [`ci/candidates/cocoon.yml`](../../ci/candidates/cocoon.yml) is the example to copy. Labels on the service say the rest:

| Label | Meaning |
| --- | --- |
| `ditto.handle-domain` | The domain new handles go under. Required. |
| `ditto.name` | The candidate's name in the report. Default: the file's name. |
| `ditto.public-host` | The host the candidate names itself by. Default `candidate.ditto.test`. |
| `ditto.expectations` | Where the image keeps its `.ditto.yml`. Default `/.ditto.yml`. |
| `ditto.implementation` | `bluesky` gives the candidate ditto's known results and sign-in steps for the Bluesky PDS. Optional. |
| `ditto.clock` | The file the candidate reads its clock offset from, under `/clock`, such as `/clock/candidate`. Mount the `clock` volume at `/clock`. The image can carry the label itself, so only builds that can move their clock claim one. Without it, the scenarios that move a clock are skipped. See [Moving the clock](#moving-the-clock). |

The candidate gets the admin password from `DITTO_ADMIN_PASSWORD`, the PLC directory at `http://plc:2582` and SMTP at `mailpit:1025`. Everything speaks plain HTTP by container name.

## Moving the clock

Scenarios marked `needs: ['clock']`, such as the token and session lifetimes in `oauth.lifetimes`, move the PDS's clock forward past a limit. ditto writes the offset to the target's clock file as `+<seconds>`, the format [libfaketime](https://github.com/wolfcw/libfaketime) reads, and only ever moves it forward, then waits 100 ms before the next call. These scenarios run after every other one, one at a time.

The Bluesky PDS runs with libfaketime added, from [`ci/bluesky-clock.Dockerfile`](../../ci/bluesky-clock.Dockerfile), for the candidate and the PDS compared with. libfaketime works on a process that reads the time through the C library. A Go binary reads the clock directly, so a Go PDS has to read the offset file itself, ideally behind a setting it only honors in development. Reading it on a timer works when the timer is shorter than 100 ms.

An image without a `.ditto.yml` of its own can get one from the candidate file, as a compose config mounted into the container with `ditto.expectations` naming it. `cocoon.yml` does this for upstream Cocoon, only while its default image runs (`DITTO_DEFAULT_IMAGE` is set then), so a fork's build passed with `--image` is read from its own file.

## Options

| Option | Meaning |
| --- | --- |
| `--image <image>` | The candidate image to test, such as a fork's build. Sets `DITTO_CANDIDATE_IMAGE` for the compose file. |
| `--env <key=value>` | Sets an environment variable on the candidate's container, on top of the candidate file's. Repeat it for more. A fork uses it for settings upstream does not have, such as a development mode that lets it reach the stub services. |
| `--compare bluesky` | Start a Bluesky PDS and compare the candidate with it. Its own spec results are shown, from its known results in [`ci/bluesky.ditto.yml`](../../ci/bluesky.ditto.yml), and do not change the exit status. |
| `--logs <file>` | Where a failed run writes the service logs. |
| `--keep` | Leave the network running after the run, to look into it. |

Every other [option](options.md) works here too.

## In GitHub Actions

[`ci/github-actions.example.yml`](../../ci/github-actions.example.yml) runs it on every push of a PDS repo.
