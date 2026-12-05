# Atelier Agent Output Archive

This local extension archives finished agent output to B2 and removes eligible local copies. It requires Atelier Extension SDK 1.17. Enable it on the daemon host for the daily job and the private `diskCleanup.archiveAgentOutputs` procedure. The daemon's existing references, update admission and stop-for-update path remain authoritative. An existing last-run marker, report, history and interrupted journal are reused.

The worker takes a reference snapshot before planning. Every local deletion requires a completed archive, a fresh process and content check, and a fresh reference answer from the daemon. The existing `artifact-retention/agent-outputs.disabled` and `artifact-retention/disabled` files stop the job.

Archives go to `<hostLabel>/atelier-agent-outputs/<stamp>` and record `hostLabel` as their source host; the B2 `archive.json` keys `atelierPrefix` and `atelierHost` still override both. A profile package sets the per-host values for `atelier-agent-outputs`: `{"hostLabel": "<label>", "protectedNames": ["<top-level output name>"]}`. Without one the label is the machine's hostname and only the built-in names are protected. The daemon reads the profile on each run and passes it to the script as `--host-label` and `--protect`.

The npm-linked `atelier-agent-outputs` command accepts a current `--refs-file`, plus optional `--data`, `--dry-run`, `--json`, `--host-label <label>` and repeatable `--protect <name>`. A direct run does not read the profile, so pass the same values it holds. In a directly unpacked extension, use `node <extension-directory>/bin/agent-outputs.mjs` with the same arguments. An independent real CLI run can upload an archive but retains the sources because there is no live daemon reference channel. A dry run skips B2.

Build the bundled entry with `npm run build`. The migrated suites use the Atelier checkout's Vitest, SQLite, Electron and isolation harness:

```sh
ATELIER_CORE_ROOT="$PWD" npm test -- --run --config "$HOME/.codex/local-extensions/atelier-agent-outputs/vitest.config.mjs" test/
```
