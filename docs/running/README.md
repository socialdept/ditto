# Running ditto

ditto takes its targets from one of three places, and every run takes the same options.

- **[A throwaway network](ci.md)**: `ditto ci` starts the candidate and a partner on a network of its own. Needs only Docker.
- **[PDSes you already run](targets.md)**: A targets file naming each PDS.
- **[An Atmosfera sandbox](atmosfera.md)**: The PDSes of a local Atmosfera network.
- **[Options](options.md)**: Choosing scenarios, reports for CI, timings.
- **[Benchmarks](bench.md)**: `ditto bench` times a PDS against the Bluesky PDS under the same load.
