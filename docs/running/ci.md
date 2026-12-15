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
| `ditto.services` | The run services the candidate is set up with, separated by spaces: `tls` when it trusts the run's CA, `relay`, `ozone`, `reports` or `appview` when its settings point at that service, `ratelimits` when it enforces the reference's rate limits, and `dns` when it looks names up on the run's DNS server. Scenarios that need one are skipped on a candidate without it. See [Run services and https](#run-services-and-https). |
| `ditto.data` | The candidate's data directory, such as `/data`, on the `candidate-data` volume. With it, the backup scenarios run. See [Restarts and backups](#restarts-and-backups). |
| `ditto.backup` | A command run inside the running candidate that writes a backup into `/ditto-backup`, the `candidate-backup` volume. Optional. Without it, ditto copies the data directory with the candidate stopped. |
| `ditto.restore` | A command run with the candidate stopped, in a container of its image with its volumes and settings, that restores `/ditto-backup` into the empty data directory. Optional, used with `ditto.backup`. |

The candidate gets the admin password from `DITTO_ADMIN_PASSWORD`, the PLC directory at `http://plc:2582` and SMTP at `mailpit:1025`. Everything speaks plain HTTP by container name, except the run services below.

## Run services and https

Some services a PDS calls are set in its settings before it starts, such as its AppView. The stubs start these once per run with fixed names and `did:web` identities, served over https on port 443:

| Host | DID | For |
| --- | --- | --- |
| `appview.ditto.test` | `did:web:appview.ditto.test` | The AppView, with `#bsky_appview` and `#bsky_notif` services. A method no scenario set answers 501, and `getRecord` answers 400 `RecordNotFound`. |
| `ozone.ditto.test` | `did:web:ozone.ditto.test` | A moderation service, with an `#atproto_labeler` service and an `#atproto_label` key. It accepts every `createReport` and answers with the report under the next id. |
| `reports.ditto.test` | `did:web:reports.ditto.test` | A report service separate from the moderation service, with an `#atproto_labeler` service. It answers `createReport` the same way. |
| `relay.ditto.test` | `did:web:relay.ditto.test` | A relay the PDS asks to crawl it, set as `PDS_CRAWLERS`. It answers every `requestCrawl` with 200. |
| `clients.ditto.internal` | none | OAuth client metadata, under a path per stub. OAuth refuses a `client_id` on `.test` as a local hostname, and `.internal` is reserved for private networks. |

Each run makes a new certificate authority with the host's `openssl` (see [`src/tls.ts`](../../src/tls.ts)) and mounts its certificate as `/ditto-tls/ca.pem` wherever the candidate file mounts it. A Node PDS trusts it with `NODE_EXTRA_CA_CERTS=/ditto-tls/ca.pem`, and a Go PDS with `SSL_CERT_DIR=/etc/ssl/certs:/ditto-tls`, which adds it to the system roots. Then label the candidate `ditto.services: tls`, and add each service its settings point at, as `ci/candidates/bluesky.yml` does with `appview` (`PDS_BSKY_APP_VIEW_*`), `ozone` (`PDS_MOD_SERVICE_*`), `reports` (`PDS_REPORT_SERVICE_*`) and `relay` (`PDS_CRAWLERS`). A PDS that sends reports to its moderation service, with no report service set, lists `ozone` only. `ci/candidates/cocoon.yml` sets `relay` with `COCOON_RELAYS` and `appview` with `COCOON_FALLBACK_PROXY`, and Cocoon has no setting for a moderation service. A PDS that refuses private addresses cannot reach these hosts, the same as the other stubs.

## The run's DNS server

The stubs also answer DNS on port 53, for TXT records scenarios set with `t.txt(name, values)`, such as the `_lexicon.<authority>` record that points an NSID's authority at the DID hosting its schema. Any other name answers NXDOMAIN, so nothing in a run reaches a real DNS server.

Each run gets a subnet of its own between `10.200.0.0/24` and `10.249.255.0/24`, and the stubs take its `.53` address, given to the compose files as `DITTO_DNS_IP`. A PDS uses the server with `dns: ['${DITTO_DNS_IP}']`. Docker's own resolver still answers container names and sends every other name to it. Then add `dns` to the candidate's `ditto.services` label, as `ci/candidates/bluesky.yml` does. If the subnet picked is already in use on the host, `ditto ci` picks another.

## Rate limits

`server.ratelimits` checks the reference PDS's rate limits. They are off in the candidate files, since every other
scenario calls from one address and the limit of 3000 calls in 5 minutes for an address would stop a full run. Run the
suite on its own, with limits on and `ratelimits` added to the services:

```sh
bun src/cli.ts ci bluesky --env PDS_RATE_LIMITS_ENABLED=true --services ratelimits --suite server.ratelimits
```

Each scenario calls from addresses of its own in `2001:db8::/32`, sent as `X-Forwarded-For`. The PDS believes the header
because ditto reaches it from the private network, which the reference trusts as a proxy by default. A PDS that reads
the client address some other way counts every scenario as one address.

Each run makes a rate limit bypass key, `DITTO_RATE_LIMIT_BYPASS_KEY`, which the Bluesky PDSes take as
`PDS_RATE_LIMIT_BYPASS_KEY`. A candidate with its own setting for it gets it through `--env`, quoted so compose fills it in:

```sh
bun src/cli.ts ci cocoon --image my-fork --env MY_RATE_LIMITS=true --env 'MY_BYPASS_KEY=${DITTO_RATE_LIMIT_BYPASS_KEY}' --services ratelimits --suite server.ratelimits
```

## Moving the clock

Scenarios marked `needs: ['clock']`, such as the token and session lifetimes in `oauth.lifetimes`, move the PDS's clock forward past a limit. ditto writes the offset to the target's clock file as `+<seconds>`, the format [libfaketime](https://github.com/wolfcw/libfaketime) reads, and only ever moves it forward, then waits 100 ms before the next call. These scenarios run after every other one, one at a time.

The Bluesky PDS runs with libfaketime added, from [`ci/bluesky-clock.Dockerfile`](../../ci/bluesky-clock.Dockerfile), for the candidate and the PDS compared with. libfaketime works on a process that reads the time through the C library. A Go binary reads the clock directly, so a Go PDS has to read the offset file itself, ideally behind a setting it only honors in development. Reading it on a timer works when the timer is shorter than 100 ms.

An image without a `.ditto.yml` of its own can get one from the candidate file, as a compose config mounted into the container with `ditto.expectations` naming it. `cocoon.yml` does this for upstream Cocoon, only while its default image runs (`DITTO_DEFAULT_IMAGE` is set then), so a fork's build passed with `--image` is read from its own file.

## Restarts and backups

The `persistence.restart` and `persistence.backup` suites check that a PDS keeps what it stored when an operator restarts it, or backs it up and restores the backup. The run's container has no Docker, so it asks `ditto ci` to act on the PDS through a folder both can see, mounted at `/control` (see [`src/operator.ts`](../../src/operator.ts)). Both run for the candidate and, with `--compare bluesky`, for the PDS compared with.

A restart stops the PDS, giving it 30 s to shut down, starts it again, restarts any service sharing its network, and waits for its health check. A backup:

1. empties `/ditto-backup`
2. runs the `ditto.backup` command inside the running PDS, when the candidate names one
3. stops the PDS
4. without a `ditto.backup` command, copies the `ditto.data` directory to `/ditto-backup`
5. empties the data directory
6. runs the `ditto.restore` command, or copies `/ditto-backup` back into the data directory
7. starts the PDS, restarts any service sharing its network (`network_mode: service:candidate`, like the mail relay in `cocoon.yml`) and waits for its health check

So the data directory has to hold everything the PDS needs, its keys included, and a PDS that makes new keys when they are missing has to keep the ones it finds. Mount the `candidate-data` volume at the data directory and `candidate-backup` at `/ditto-backup`, as [`ci/candidates/cocoon.yml`](../../ci/candidates/cocoon.yml) does. A candidate without a `ditto.data` label skips the backup suite.

## Options

| Option | Meaning |
| --- | --- |
| `--image <image>` | The candidate image to test, such as a fork's build. Sets `DITTO_CANDIDATE_IMAGE` for the compose file. |
| `--env <key=value>` | Sets an environment variable on the candidate's container, on top of the candidate file's. Repeat it for more. A fork uses it for settings upstream does not have, such as a development mode that lets it reach the stub services. |
| `--services <names>` | Adds run services (`tls`, `relay`, `ozone`, `reports`, `appview`, `dns`, `ratelimits`) to the ones the candidate file's `ditto.services` label lists. A fork set up with a service upstream has no setting for passes it here, with the settings in `--env`. |
| `--compare bluesky` | Start a Bluesky PDS and compare the candidate with it. Its own spec results are shown, from its known results in [`ci/bluesky.ditto.yml`](../../ci/bluesky.ditto.yml), and do not change the exit status. |
| `--logs <file>` | Where a failed run writes the service logs. |
| `--keep` | Leave the network running after the run, to look into it. |

Every other [option](options.md) works here too.

## In GitHub Actions

[`ci/github-actions.example.yml`](../../ci/github-actions.example.yml) runs it on every push of a PDS repo.
