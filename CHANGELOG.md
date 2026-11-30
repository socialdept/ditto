# Changelog

All notable changes to ditto are documented in this file. Until 1.0, a minor version (0.2, 0.3) can break existing setups, and its entry says what to change.

## Version 0.1.0

The first release, tagged from the state of `main` on 2026-11-29.

### Added
- **`ditto ci`** starts a throwaway network with the Bluesky reference PDS, a partner PDS, a PLC directory, Mailpit and the candidate, runs every scenario and removes the network.
- **`ditto run`** tests PDSes that are already running, named in a targets file or an Atmosfera sandbox.
- **Suites** for accounts and sessions, identity, email flows, records and blobs, sync and the firehose, admin, account migration and OAuth.
- **Known results** in the candidate's own `.ditto.yml`, carried in its image, with `fail`, `differs` and `skip` entries.
- **JUnit output** with `--junit`, and JSON with `--json`.
