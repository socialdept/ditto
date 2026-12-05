# Options

These work with `run` and with `ci`.

| Option | Meaning |
| --- | --- |
| `--target <name>` | Run only this target. Repeatable. `--candidate` is its old name and still works. |
| `--compare <name>` | Also compare every other target with this one, call by call. See [comparing](../getting-started/how-a-run-judges.md#comparing-with-another-pds). With `ci`, the one name is `bluesky`. |
| `--fail-on-differences` | Fail the run when a target differs from the one it is compared with. |
| `--suite <prefix>` | Only suites whose name starts with this, such as `server.sessions`. Repeatable. |
| `--grep <text>` | Only scenarios whose title contains this. |
| `--kind happy\|sad` | Only happy paths or only sad paths. |
| `--concurrency <n>` | Scenarios run at once. Default 4. |
| `--seed <text>` | The seed for scenarios' random values. Every run prints the one it used, so a failure can be replayed with it. |
| `--expectations [name=]<file>` | A target's [.ditto.yml](../expectations/ditto-yml.md) from disk. The name can be left out when one target is under test. |
| `--write-expectations <file>` | Add a `fail` entry for every scenario the target fails against the spec, keeping existing entries. |
| `--json <file>` | Write the full results, every normalized call included. |
| `--junit <file>` | Write JUnit XML for CI: one test suite per target, one test case per scenario. Fail and xpass are failures, and so are differences with `--fail-on-differences`. Skip and xfail are skipped. Drift and differences otherwise pass, with their findings in the output. |
| `--timings` | Show each method's median and 95th percentile response time for each target. |
| `--verbose` | Show notes, accepted differences and known failures as well as drift and failures. |

With `ci` and `--atmos`, files given to `--json` and `--junit` must be inside the ditto folder, which the run's container mounts.

`bun src/cli.ts list` lists the scenarios and their ids.
