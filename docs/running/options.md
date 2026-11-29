# Options

These work with `run` and with `ci`.

| Option | Meaning |
| --- | --- |
| `--candidate <name>` | Compare only this candidate. Repeatable. |
| `--suite <prefix>` | Only suites whose name starts with this, such as `server.sessions`. Repeatable. |
| `--grep <text>` | Only scenarios whose title contains this. |
| `--kind happy\|sad` | Only happy paths or only sad paths. |
| `--concurrency <n>` | Scenarios run at once. Default 4. |
| `--expectations [name=]<file>` | A candidate's [.ditto.yml](../expectations/ditto-yml.md) from disk. The name can be left out when there is one candidate. |
| `--write-expectations <file>` | Add a `fail` entry for every scenario the candidate fails, keeping existing entries. |
| `--json <file>` | Write the full results, every normalized call included. |
| `--junit <file>` | Write JUnit XML for CI: one test suite per candidate, one test case per scenario. Fail, xpass and scenarios the reference disagrees with are failures, skip and xfail are skipped, drift passes with its findings in the output. |
| `--timings` | Show each method's median and 95th percentile response time, reference against each candidate. |
| `--verbose` | Show notes, accepted differences and known failures as well as drift and failures. |

With `ci` and `--atmos`, files given to `--json` and `--junit` must be inside the ditto folder, which the run's container mounts.

`bun src/cli.ts list` lists the scenarios and their ids.
