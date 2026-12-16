# Benchmarks

`ditto bench` times a PDS against the Bluesky PDS under the same load. It starts the same throwaway network as
`ditto ci`, fills the candidate and a Bluesky PDS with the same accounts and records, runs the same workloads against
each one in turn, and reports the throughput, latency, CPU, memory and disk of each.

```sh
bun src/cli.ts bench cocoon --image ghcr.io/example/my-pds:dev --size S
```

Both PDSes run with the same CPU and memory limits, 4 CPUs and 4 GB unless `--cpus` and `--memory` say otherwise. The
Bluesky PDS is the plain release image ditto pins, without the clock ditto ci builds into it.

Filling the Bluesky PDS takes the longest. Its results stay the same for the same size, seed and limits, so
`--candidate-only` leaves it out, for comparing a new build against an earlier run.

## Sizes

| Size | Accounts | Records | Largest accounts |
| --- | --- | --- | --- |
| `tiny` (default) | 50 | 20,000 | 5,000 records |
| `S` | 1,000 | 1,000,000 | 100,000 records |
| `M` | 10,000 | 30,000,000 | 1,000,000 and 3,000,000 records |
| `L` | 50,000 | 300,000,000 | 1,000,000, 5,000,000 and 10,000,000 records |

Records per account follow a long tail, so most accounts are small and a few are large. They are likes, posts,
follows, reposts, blocks and list items, in about the proportions of the network's repos. The accounts and records come
from `--seed`, so every PDS gets the same ones and a run can be repeated. Each PDS is filled through
`createAccount` and `applyWrites`, 200 records at a time, and the time that takes is the first result.

M and L need more disk and memory than most laptops have.

## Workloads

Each workload runs for `--duration` seconds (default 60) with `--concurrency` loops (default 32). `--workload` picks
some of them.

| Workload | Load |
| --- | --- |
| `writes` | createRecord 40%, applyWrites of 1 to 10 creates 25%, putRecord of the profile 15%, deleteRecord 20%. 10% of writes go to 3 busy accounts and 2% to the largest accounts. |
| `reads` | Without auth: repo.getRecord, sync.getRecord with its proof, listRecords from the start and from the middle of a collection, describeRepo, getLatestCommit and getRepoStatus. 10% of reads are of the largest accounts. |
| `sync` | getRepo of whole repos, as a relay filling in. One loop fetches the largest accounts again and again. |
| `neighbors` | Half the loops write to the largest accounts while the other half read small accounts' records, which shows how much one large repo slows the others. |
| `firehose` | One subscribeRepos consumer for every four loops while the loops create records, with the delay from a commit's time to its arrival. One more consumer replays from cursor 0. |
| `appview` | Signed-in app.bsky calls the PDS forwards to its AppView, as a client makes them on every screen: getTimeline, getProfile, listNotifications and getPostThread. The AppView is the run's stub, which answers at once with pages of realistic size, so the time is the PDS's own: checking the token, signing a service token, forwarding and passing the answer back. |

## Results

The run prints a table for each workload, the PDSes side by side, and writes it to
`reports/bench-<size>-<time>.md` with the full results beside it as JSON, or to the file `--json` names. CPU is a
percentage of one core, read from each container's cgroup, so 400% is all of 4 CPUs. Memory is shown twice: the
container's total, which includes the page cache the kernel gives back under pressure, and the processes' own memory.

The load comes from one Bun process in a container on the same machine, so a fast PDS can be held back by it. Compare
results from the same machine, and look at a PDS's CPU: a PDS well under its limit is waiting on something else.
