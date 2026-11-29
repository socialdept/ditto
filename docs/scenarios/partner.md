# The partner PDS

Migration needs a second PDS. A second reference PDS becomes the **partner**: never a candidate, it is the other end of each move, so every move has the reference implementation on one side.

| Runs on | The partner |
| --- | --- |
| [`ditto ci`](../running/ci.md) | The network's `partner` service. |
| [An Atmosfera sandbox](../running/atmosfera.md) | The sandbox's second reference PDS. |
| [A targets file](../running/targets.md) | The target named by `"partner"`, beside `"reference"`. |

 Scenarios that need it declare `{ needs: ['partner'] }` and are skipped without one.

In a scenario, `t.partner` is a context for the partner PDS. Its calls join the transcript as setup steps labeled `partner …`, so only their status and error are compared. Its handles carry a short code for the target they belong to, since every target's run shares the partner.
