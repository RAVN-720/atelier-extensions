# Atelier Worktree Cache Retention

This local extension supplies the bounded worktree cleanup runner for Atelier Extension SDK 1.18 and later in the 1.x series. Enable it on the daemon host to restore the daily job and private `diskCleanup.pruneWorktreeCaches` RPC. Current cores provide a fresh ownership snapshot through `host.worktreeOwners()`. On worker hosts, the snapshot comes from the coordinator and the worker never reads its local database for ownership. The extension expands `~/` paths using the worker's home, merges co-owners conservatively, and passes a private manifest to the cleanup child through `--owners-file`. A missing snapshot returns `skipped: { 'worktree-caches': 'refs-unavailable' }` without launching a child or advancing the daily marker. The last-run marker, latest report and retention history remain under the host data directory.

The optional host contract is `worktreeOwners(): Promise<{ version: 1, generatedAt: number, repositories: string[], owned: Array<{ path: string, state: 'active' | 'finished', finishedAt: number | null, taskIds: string[] }> } | null>`. `generatedAt` carries the snapshot freshness time; the manifest's `dataDir` matches the child's `--data` argument. The core owns the request lifetime and releases it after reading the snapshot. Each child receives its own private manifest, removed when the child exits or fails.

For older cores without `worktreeOwners`, the extension sends a private `--owners-request` instead. `bin/worktree-owners.mjs` retains the legacy SQL fallback: the standalone child reads the file-backed host database through a read-only `node:sqlite` connection and one transaction, including historical ownership outputs, task completion times and active visits. Both paths use `manifestFromOwners` for worker-local path normalization and co-owner merging.

Worktrees under the home checkout, the stable checkout, the data directory, `~/Documents/Codex` and `~/Library` are never touched. A profile package can name more such directories for `atelier-worktree-caches`: `{"excludedRoots": ["~/<dir>", "/absolute/dir"]}`. The daemon reads it on each run and writes the roots into the ownership manifest as `extraExcludedRoots`.

Both daemon and standalone cleanup acquire a separate SQLite transaction lock before inspecting worktrees and hold it through report writing. Concurrent callers skip with `cleanup-busy`; process exit releases the lock, including after an interruption. The lock file stays in place to preserve its identity. Dry runs may create this private lock file but write no reports. Invalid ownership fails closed; a missing ownership database also fails closed on the legacy `--owners-request` path. Incomplete runs do not advance the daily marker. Ownership that expires during inspection stops further deletion.

The CLI runs independently with a valid ownership manifest. After linking the npm command, use:

```sh
atelier-worktree-caches --dry-run --json --owners-file /absolute/path/worktree-owners.json
```

For an extension archive unpacked directly by the daemon installer, run `node <extension-directory>/bin/worktree-caches.mjs` with the same arguments. The optional `--data DIR` defaults to `ATELIER_DATA` or the standard Atelier data directory. Dry runs create no retention report or marker. The whole-worktree proof may still read configured remotes.

The CLI includes the same read-only process scan, non-following filesystem removal and retention report helpers used by Atelier's artifact retention. It shares the existing `artifact-retention/disabled` and `artifact-retention/worktree-caches.disabled` files.

Build the bundled entry with `npm run build`. The integration tests use the Atelier checkout's Vitest and isolation harness, with standalone Node 22.13+ for built-in SQLite (Electron omits `node:sqlite`). The service also launches standalone `node` from PATH when hosted by Electron; a missing or unsupported runtime fails closed. Run the integration tests from the `atelier-extensions` repository root:

```sh
ATELIER_CORE_ROOT="$HOME/atelier" node "$HOME/atelier/node_modules/vitest/vitest.mjs" run --config packages/atelier-worktree-caches/vitest.config.mjs
```
