# Atelier Worktree Cache Retention

This local extension supplies the ownership snapshot and bounded worktree cleanup runner for Atelier Extension SDK 1.17 and later. Enable it on the daemon host to restore the daily job and private `diskCleanup.pruneWorktreeCaches` RPC. The daemon sends a small private request to the cleanup child. The child reads the file-backed host database through a read-only `node:sqlite` connection and one transaction, including every historical ownership output, task completion time and active visit. It never reuses a previous ownership manifest. The last-run marker, latest report and retention history remain under the data directory.

Worktrees under the home checkout, the stable checkout, the data directory, `~/Documents/Codex` and `~/Library` are never touched. A profile package can name more such directories for `atelier-worktree-caches`: `{"excludedRoots": ["~/<dir>", "/absolute/dir"]}`. The daemon reads it on each run and writes the roots into the ownership manifest as `extraExcludedRoots`.

Both daemon and standalone cleanup acquire a separate SQLite transaction lock before reading ownership and hold it through report writing. Concurrent callers skip with `cleanup-busy`; process exit releases the lock, including after an interruption. The lock file stays in place to preserve its identity. Dry runs may create this private lock file but write no reports. Invalid ownership or a missing database fails closed; incomplete runs do not advance the daily marker. Ownership that expires during inspection stops further deletion. No core database writes or host interface changes are required.

The CLI runs independently with a valid ownership manifest. After linking the npm command, use:

```sh
atelier-worktree-caches --dry-run --json --owners-file /absolute/path/worktree-owners.json
```

For an extension archive unpacked directly by the daemon installer, run `node <extension-directory>/bin/worktree-caches.mjs` with the same arguments. The optional `--data DIR` defaults to `ATELIER_DATA` or the standard Atelier data directory. Dry runs create no retention report or marker. The whole-worktree proof may still read configured remotes.

The CLI includes the same read-only process scan, non-following filesystem removal and retention report helpers used by Atelier's artifact retention. It shares the existing `artifact-retention/disabled` and `artifact-retention/worktree-caches.disabled` files.

Build the bundled entry with `npm run build`. The integration tests use the Atelier checkout's Vitest and isolation harness, with standalone Node 22.13+ for built-in SQLite (Electron omits `node:sqlite`). The service also launches standalone `node` from PATH when hosted by Electron; a missing or unsupported runtime fails closed. Run from this repository:

```sh
ATELIER_CORE_ROOT="$HOME/atelier" node "$HOME/atelier/node_modules/vitest/vitest.mjs" run --config packages/atelier-worktree-caches/vitest.config.mjs
```
