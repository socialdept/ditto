# How a run judges a PDS

Each target is judged on its own against the AT Protocol spec. No other PDS's answers count as correct. A run can also compare the targets with one of them, call by call, and that comparison is reported next to the spec verdict, apart from it.

## The spec verdict

A scenario states what the protocol expects of a few calls: the status, the declared error, the state afterwards. ditto runs it on every target and checks two things:

| Finding | Meaning |
| --- | --- |
| **fail** | A check in the scenario does not hold, the scenario crashes, or a response does not validate against its lexicon. |
| **drift** | The lexicons find something that is not a failure, such as an error name the method does not declare. |
| **note** | Shown with `--verbose`. |

The worst finding is the verdict: pass, drift or fail. A [.ditto.yml](../expectations/ditto-yml.md) adds xfail, xpass and skip.

> [!NOTE]
> The scenarios do not cover the whole spec yet, and not every check names the part of the spec it comes from. Until they do, compare with a known PDS as well, and treat a difference as a question about the spec.

## Comparing with another PDS

With `--compare <name>`, every other target's calls are compared with that target's, after [normalizing](#normalizing). A difference is one of:

- A different status or error name, or a call one of them never reached.
- A missing field, a different type or a different value in a body, or a different content type.
- An extra field or a different error message, shown only with `--verbose`.

Each target gets a second result next to its verdict: the same, or differs. The target compared with is judged against the spec like any other, so a run shows where it breaks the spec too.

## Normalizing

Before comparing, values that differ for no protocol reason are replaced with placeholders: DIDs (`<did:1>`), CIDs, record keys, revisions, tokens, times, the PDS's own host and DID, and the handle domain. Placeholders are numbered in the order they appear, so the same DID used twice on one server must also be the same DID twice on the other.

## Lexicon checks

Responses are checked against the lexicons with `@atproto/lexicon`, and repositories and record proofs are verified with `@atproto/repo`.

## Exit status

The run exits with 1 when a target under test has a spec failure, or a known failure that passes. When the run compares with a target, that target's own results are shown but do not decide the exit status, unless it is the only target. Differences fail the run only with `--fail-on-differences`.
