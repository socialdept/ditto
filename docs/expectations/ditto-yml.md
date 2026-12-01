# The .ditto.yml file

A PDS records what it knows about itself in a `.ditto.yml` in its own repo: failures it has not fixed yet, differences it makes on purpose, and scenarios it does not implement.

## Where ditto finds it

The image carries it, so the expectations always match the build being tested. Copy it in from the Dockerfile:

```dockerfile
COPY .ditto.yml /.ditto.yml
# Only needed for another path:
LABEL ditto.expectations=/.ditto.yml
```

With `ci` and `--atmos`, ditto finds the PDS's running container and reads the file from it. It looks at the path in the `ditto.expectations` label, or at `/.ditto.yml` when there is no label. A label that names a missing file is an error.

`--expectations <file>` takes the file from disk instead, which is handy while editing it. Use `--expectations <name>=<file>` when more than one target is under test. A targets file can also give `expectations` on the target, as a path relative to the targets file. The run's first lines say where each target's expectations came from.

## Entries

```yaml
expectations:
  # Known spec failure, to be fixed. Narrowed to the call that fails, so any other failure still shows.
  - scenario: repo.records.create-record-refuses-a-post-that-fails-its-lexicon
    status: fail
    reason: Record validation is not built yet.
    bug: https://github.com/example/pds/issues/12
    match:
      label: com.atproto.repo.createRecord

  # Deliberate difference from the PDS a run compares with. Only the findings that match are forgiven.
  - scenario: server.*
    status: differs
    reason: The missing-token error is named Unauthorized on purpose.
    match:
      - detail: "Error Unauthorized, reference AuthMissing."
      - detail: "Lexicon: Unauthorized is not declared*"

  # Not implemented. Not run.
  - scenario: repo.blobs.*
    status: skip
    reason: Blob storage is tested in its own suite.
```

| Key | Meaning |
| --- | --- |
| `scenario` | An id from `ditto list`, or a prefix ending in `*`. |
| `status` | `fail`, `differs` or `skip`. |
| `reason` | Why. Required on every entry. |
| `bug` | A link to the issue. Optional. |
| `match` | Narrows the entry to findings whose `label` (the step), `path` (the body path, `[]` for any index) and `detail` (the finding's text) match. Patterns are whole strings with `*` as a wildcard. A list matches any of its items. |

Beside `expectations`, the file takes [`mail.codes`](mail-codes.md) and [`oauth.sign-in`](oauth-sign-in.md).

## How entries change the result

| Status | Scenario fails | Scenario passes or only drifts |
| --- | --- | --- |
| `fail` | `xfail`, the run stays green | `xpass`, the run fails until the entry is removed or changed to `differs` |
| `differs` | spec failures still count | matching differences and drift become notes, and the rest still count |
| `skip` | not run | not run |

`fail` is for the spec verdict, and `differs` for the comparison with another PDS and for drift. A `differs` entry never forgives a spec failure. A `fail` entry never covers drift, so a scenario that only drifts shows as `xpass` with its drift listed. A `fail` entry with a `match` only covers failures it matches. A scenario that fails some other way still fails. Entries that name no scenario, and entries that did nothing in a run, are listed after the results, so the file does not go stale.

## Writing a first baseline

`--write-expectations <file>` adds a `fail` entry for every scenario the target fails against the spec, keeping every entry already there. Only the `expectations` block is rewritten. The rest of the file, comments included, stays as written. It is a starting point: replace each generated reason with the real one.

## Upgrading from 0.1

Before 0.2, a candidate was judged by how it differed from the reference PDS, so a `fail` entry could cover a difference. Now a scenario fails only on the spec, and such an entry shows as `xpass`. Remove it, or change it to `differs` if the run compares with that PDS. The `xpass` lines after a run name each such entry.

## Where the format comes from

The format borrows from existing conformance suites: strict expected failures from pytest's `xfail(strict=True)`, a required reason and trailing wildcards from Chromium's TestExpectations, per-finding granularity from the web-platform-tests expectation metadata, and skipping unimplemented cases from Autobahn's `exclude-cases`.
