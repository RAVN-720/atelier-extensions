# Atelier Agent Output Archive

This local extension archives finished agent output to B2 and removes eligible local copies. It requires Atelier Extension SDK 1.17. Enable it on the daemon host for the daily job and the private `diskCleanup.archiveAgentOutputs` procedure. The daemon's existing references, update admission and stop-for-update path remain authoritative. An existing last-run marker, report, history and interrupted journal are reused.

An ordinary output entry is eligible only when its newest descendant (including the entry itself) is at least 7 days old. The worker takes a reference snapshot before planning. Every archive deletion requires a completed archive, a fresh process and content check, and fresh references from its local read-only source (or the daemon on older hosts). The existing `artifact-retention/agent-outputs.disabled` and `artifact-retention/disabled` files stop the job.

Archives go to `<hostLabel>/atelier-agent-outputs/<stamp>` and record `hostLabel` as their source host; the B2 `archive.json` keys `atelierPrefix` and `atelierHost` still override both. A profile package sets the per-host values for `atelier-agent-outputs`: `{"hostLabel": "<label>", "protectedNames": ["<top-level output name>"]}`. Without one the label is the machine's hostname and only the built-in names are protected. The daemon reads the profile on each run and passes it to the script as `--host-label` and `--protect`.

The npm-linked `atelier-agent-outputs` command accepts either a current `--refs-file` or `--refs-source <archive-refs.cjs> --database <atelier.db>`, plus optional `--data`, `--dry-run`, `--json`, `--host-label <label>` and repeatable `--protect <name>`. A direct run does not read the profile, so pass the same values it holds. In a directly unpacked extension, use `node <extension-directory>/bin/agent-outputs.mjs` with the same arguments. An independent real CLI run with `--refs-file` can upload an archive but keeps the sources. With `--refs-source <archive-refs.cjs> --database <atelier.db>`, agent-outputs reads live references itself. Codex sessions still need daemon IPC for account homes, so an independent run keeps everything. A dry run skips B2.

Build the bundled entry with `npm run build`. The migrated suites use the Atelier checkout's Vitest, SQLite, Electron and isolation harness:

```sh
cd <core-worktree>
ATELIER_CORE_ROOT="$PWD" npm test -- --run --config <extensions-worktree>/packages/atelier-agent-outputs/vitest.config.mjs test/
```

## Marker-proven capture directories (1.3.0)

A capture directory at any depth in an output entry, including the entry itself, can be deleted locally without B2 or the 7-day wait. Its regular, non-symlinked `CACHEDIR.TAG` (at most 4 KiB, opened without following links) must begin with `Signature: 8a477f597d28d172789f06886806bc55` followed by a newline and contain a line matching `^# atelier-regenerable: [a-z0-9-]{1,64}$`; a standard cache tag alone is insufficient. Every descendant must be a real directory or a regular `png`, `jpg`, `jpeg`, `webp`, `gz`, `txt`, `json`, `jsonl`, `log` file or the marker, readable and at least one hour quiet. Credential-like names, symlinks, special files, unexpected file types, hidden/unsafe/protected entry names, current references and process use all prevent pruning. Fresh process and reference checks precede each entry's synchronous recheck and deletion. The job uses the existing triggers and lock, considers at most 200,000 descendants per entry, and prunes at most 5,000 directories per run. Other files retain the archive policy. Pruning still runs if zstd or B2 configuration prevents archiving. `artifact-retention/agent-outputs-prune.disabled` stops only pruning; the existing whole-job switches stop both phases. Reports separate `pruned` paths/bytes and dry-run `prunePlanned` from archive-only `deleted`; `freedBytes` includes both. Producer layout and compressed style-dump instructions are in `~/atelier-private/plan/theme-checks/README.md`. Existing unmarked captures are not retroactively marked.

## Codex session transcripts (1.2.0)

The `codex-sessions` feature shares the archive engine, uploader, reports and update admission with agent outputs. Core supplies every managed account home and resumable thread reference; personal Codex homes are excluded. Only regular `sessions/YYYY/MM/DD/rollout-*.jsonl` files with mtime at least 30 days old qualify. Symlinks, malformed headers, chat/task/subagent thread families, open files and running threads stay local. Unfinished tasks and every chat (including archived conversations) retain their threads; finished task stage threads may be archived.

Daily retention and the existing disk-pressure trigger run this source after outputs. Archives contain `manifest.jsonl`, `archive.tar.zst`, `SHA256SUMS` and `completion.json` under `<host>/atelier-codex-sessions/<stamp>/`. This source ignores `atelierPrefix` and arbitrary prefix overrides. Caps are 20,000 files / 8 GiB, oldest first. After completion acceptance, each day-grouped chunk (up to 500 files) gets fresh processes, manifest comparison and live references before synchronous deletion. Empty date directories are removed, but `sessions/` remains.

`artifact-retention/codex-sessions.disabled` stops just this feature; `disabled` stops both. State uses `codex-sessions.lock`, `codex-sessions-run.json`, `codex-sessions-run-deleted.jsonl`, `codex-sessions-refs.json`, `codex-sessions-last-run.json` and `codex-sessions-latest.json`. The `${domain}-refs.json` snapshot is written only on hosts without the local source; source-mode runs remove any stale snapshot. Shared history records the domain and object for every deletion. Interrupted jobs recover the journal before planning another archive. The host-only procedure is `diskCleanup.archiveCodexSessions {"dryRun":true}` (omit `dryRun` for a real run).

To restore, use the latest report/history to find the prefix, download all four objects through the B2 console or an environment-only credential wrapper, verify `shasum -a 256 -c SHA256SUMS`, then extract the required member:

```sh
zstd -dc archive.tar.zst | tar -xpf - -C "$HOME" '.codex-atelier-1/sessions/YYYY/MM/DD/rollout-…-<uuid>.jsonl'
```

Keep existing files intact when restoring. Core `docs/codex-sessions-retention.md` gives the full operator procedure. No credentials, configs, SQLite databases, memories or goals are changed.

## Runtime policy

The embedded Rust module checks archive counters and capacity and keeps at most 128 distinct warning digests per service. A repeated warning may appear again after eviction. Only services with active callers are held for disposal. The child protocol still enforces the cumulative 64 MiB output limit and parses the last nonblank report.

After editing the kernel, run `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed. Run `npm run build` to verify the checksums and bundle the module.

Version 1.3.4 shares one stop signal per archive run. Rust decides whether
to start, join, wait or cancel, and limits update admission retries. Disposal
interrupts retries and invalidates queued and stale calls. A manual update
stop permits another run after the current child closes and admission is
released. Run `npm test` after building for the bundled lifecycle checks.
These tests replace the worker with an in-memory child.

Version 1.4.0 runs on Windows. The run lock there is a file created
exclusively with the owner pid and start time; a lock whose pid has exited, or
which is older than six hours, is renamed aside and taken once more. macOS and
Linux keep the perl flock. zstd is taken from `/opt/homebrew/bin/zstd`, then
from `PATH` (`zstd.exe` on Windows); without one a run skips with
`zstd-missing` before touching any source. Windows archives use
`%SystemRoot%\System32\tar.exe` without `nice`.
