# How a run judges a candidate

For each scenario, ditto runs it on the reference and on every candidate at the same time, then compares the two transcripts call by call:

| Finding | Meaning |
| --- | --- |
| **fail** | A different status or error name, a call the candidate never reached, a broken expectation, or a response that does not validate against the lexicon. |
| **drift** | The same status, but the body has a missing field, a different type or a different value, or the candidate returns an error name its lexicon does not declare. |
| **note** | An extra field or a different error message. Shown with `--verbose`. |

A scenario the reference itself fails is marked as disagreeing with the reference. The scenario is wrong, not the candidate.

## Normalizing

Before comparing, values that differ for no protocol reason are replaced with placeholders: DIDs (`<did:1>`), CIDs, record keys, revisions, tokens, times, the PDS's own host and DID, and the handle domain. Placeholders are numbered in the order they appear, so the same DID used twice on one server must also be the same DID twice on the other.

## Lexicon checks

Responses are checked with the lexicons and libraries the reference implementation publishes (`@atproto/api`, `@atproto/lexicon`), so a candidate is judged by the reference's own rules. Repositories and record proofs are verified with `@atproto/repo`.

## Exit status

The run exits with 1 when any candidate fails or any scenario disagrees with the reference. Known results from a [.ditto.yml](../expectations/ditto-yml.md) change what counts as a failure.
