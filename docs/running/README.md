# Running ditto

ditto takes its targets from one of three places. Every run takes the same [options](options.md).

- **[A throwaway network](ci.md)**: `ditto ci` starts the reference, a partner and the candidate on a network of its own. Needs only Docker.
- **[PDSes you already run](targets.md)**: A targets file naming each PDS.
- **[An Atmosfera sandbox](atmosfera.md)**: The PDSes of a local Atmosfera network.
- **[Options](options.md)**: Choosing scenarios, reports for CI, timings.
