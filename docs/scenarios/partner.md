# The partner PDS

Migration needs a second PDS. It is the **partner**: never judged itself, it is the other end of each move. It runs the Bluesky PDS, because a move needs a PDS whose side of it is known to work.

| Runs on | The partner |
| --- | --- |
| [`ditto ci`](../running/ci.md) | The network's `partner` service. |
| [An Atmosfera sandbox](../running/atmosfera.md) | The sandbox's second PDS of the reference flavor. |
| [A targets file](../running/targets.md) | The target named by `"partner"`. |

 Scenarios that need it declare `{ needs: ['partner'] }` and are skipped without one.

In a scenario, `t.partner` is a context for the partner PDS. Its calls join the transcript as setup steps labeled `partner …`, so only their status and error are compared. Its handles carry a short code for the target they belong to, since every target's run shares the partner.
