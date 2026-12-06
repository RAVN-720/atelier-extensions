# Atelier artifact retention

This optional extension owns whole-directory retention for daemon releases, TestFlight
build roots and TestFlight CI workdirs, plus the TestFlight preflight cleanup of
large files in terminal build roots. The package has no runtime npm dependencies.

Unpack the archive into `<dataDir>/extensions/atelier-artifact-retention/`, where
the daemon user owns each file and no file or directory is writable by group or
other users. Add `atelier-artifact-retention` to the enabled list in
`<dataDir>/extensions.json`. The updater, TestFlight publisher and existing
`scripts/artifact-retention.mjs` operator command read the same installation
directly, including when the daemon is offline. Enabling this package grants it
the publishing process's local user authority.

Use the operator command from the Atelier checkout. It retains `--dry-run`,
`--json`, `--data DIR`, `--repo DIR`, `--live-commit SHA` and
`--domains daemon-releases,testflight,testflight-ci`. It defaults to
`ATELIER_DATA` or the normal Atelier data directory, and `ATELIER_SOURCE_REPO`
or the stable checkout. An unavailable extension returns a successful skipped
report after validating the flags.

Acquisition and contention still use `daemon-update-owner` and
`testflight/release.lock`. The publisher passes its held lock to the appropriate
operation. Reports retain `artifact-retention/latest.json`,
`artifact-retention/history.jsonl`, and `testflight/cleanup-latest.json`.
The off switch remains `artifact-retention/disabled` for whole-root retention.

Run `npm test` from this package for the filesystem regression suite with Vitest.
Fixtures use temporary directories and injected repository/process observations.
On macOS, set `ATELIER_RETENTION_ELECTRON` to an existing Electron executable to
include the optional ASAR filesystem regression.
