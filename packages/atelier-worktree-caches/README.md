# Atelier Worktree Cache Retention

This local extension supplies the ownership snapshot and bounded worktree cleanup runner for Atelier Extension SDK 1.17 and later. Enable it on the daemon host to restore the daily job and private `diskCleanup.pruneWorktreeCaches` RPC. The daemon continues to use the existing worktree owners file, last-run marker, latest report and retention history under its data directory.

Worktrees under the home checkout, the stable checkout, the data directory, `~/Documents/Codex` and `~/Library` are never touched. A profile package can name more such directories for `atelier-worktree-caches`: `{"excludedRoots": ["~/<dir>", "/absolute/dir"]}`. The daemon reads it on each run and writes the roots into the ownership manifest as `extraExcludedRoots`.

The CLI runs independently with a valid ownership manifest. After linking the npm command, use:

```sh
atelier-worktree-caches --dry-run --json --owners-file /absolute/path/worktree-owners.json
```

For an extension archive unpacked directly by the daemon installer, run `node <extension-directory>/bin/worktree-caches.mjs` with the same arguments. The optional `--data DIR` defaults to `ATELIER_DATA` or the standard Atelier data directory. Dry runs create no retention report or marker. The whole-worktree proof may still read configured remotes.

The CLI includes the same read-only process scan, non-following filesystem removal and retention report helpers used by Atelier's artifact retention. It shares the existing `artifact-retention/disabled` and `artifact-retention/worktree-caches.disabled` files.

Build the bundled entry with `npm run build`. The migrated tests use the Atelier checkout's Vitest, SQLite, Electron and isolation harness. Run them from that checkout:

```sh
ATELIER_CORE_ROOT="$PWD" npm test -- --run --config "$HOME/.codex/local-extensions/atelier-worktree-caches/vitest.config.mjs" test/
```
