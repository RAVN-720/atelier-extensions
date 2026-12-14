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

## What version 1.4.1 protects

Before planning or deleting a cache or a whole worktree, the runner checks other worktrees with the same job name in the same project. It matches Git registrations, submodule checkouts and the project's on-disk layouts. A peer can block deletion but cannot supply ownership. The report uses `sibling-veto` for a group with an active, locked, excluded, dirty, busy, unowned or unverifiable peer. Unrelated projects can reuse the same name.

The runner identifies main checkouts before walking source files. A main checkout remains protected even when it appears only in an ownership record. An external linked checkout with a missing common Git directory stays protected along with every related layout and alias. The runner can continue elsewhere only when it can verify the missing directory and bound the affected paths. Unreadable ownership or an unknown alias boundary stops all deletion. An incomplete repository list blocks early cleanup across the host. Independent ordinary cleanup can continue if the affected paths are known.

Git registrations protect peers under both the registered name and the physical directory name within the declaring project. For missing owner paths, the runner rechecks the existing ancestor and the first missing component before planning or deleting anything. A new alias can change ownership anywhere on the host, so the runner stops and requires a fresh scan.

Ordinary retention waits 24 hours after the later of completion or source/Git activity. A lone unowned worktree needs 48 hours. Removing a complete worktree still requires seven days and Git proof that the remote can restore it.

| Caller | Ordinary cleanup | Early cleanup |
| --- | --- | --- |
| Real disk check with coordinator ownership | Apply | Apply when still at least 90% used |
| Host dry run with coordinator ownership | Preview | Preview at the same threshold |
| Host apply, daily job, standalone CLI or legacy SQL | Existing mode | Off |
| Simulated disk check | Existing simulation | Off |

The worker checks its data volume after ordinary cleanup and before and after each early target. With pressure and candidates remaining it requests one more coordinator snapshot. Both snapshots must be current and agree on the group. Only directly finished worktrees idle for at least 12 hours and still below the ordinary deadline can qualify. The runner checks at most eight root caches, oldest first. A rejected inspection uses a slot. A preview leaves files and retention records alone. An actual run can stop sooner when usage drops below 90%.

Early recovery requires clean Git state, quiet peers and caches, ignored content on the data volume and a verified local inventory. Missing proof keeps the target. The cleaner never runs a project's rebuild commands.

| Root | Evidence | Rebuild from the worktree |
| --- | --- | --- |
| `.venv` | Tracked Python project and uv lock, uv metadata, installed distribution records and complete bootstrap scripts matching known uv templates (unknown or edited scripts keep the environment) | `uv sync --frozen` |
| `.mypy_cache` | Tracked Python project, mypy tag and recognized JSON or SQLite cache | Run the project's mypy check |
| `node_modules` | Tracked npm manifest and lock, installed lock, matching package archives and bins | `npm ci` |

## Inspect a run or stop early cleanup

Use the worker data directory's `artifact-retention/worktree-caches-latest.json`, `history.jsonl` and `worktree-caches-last-run.json`. Check the loaded package version and match the host log and marker to a real disk check. The optional `pressure` summary describes a subset of the sweep. The total already includes its deletions and allocated-byte estimate. Compare signed available-space changes separately for each interval. A null space reading means unknown. If the initial or final reading is missing, the runner records a `volume` blocker and retains the completed deletion totals. Compute a change in free space only when both readings are present. APFS shared extents and concurrent writers can make these changes differ from allocated bytes. The 90% trigger is independent of the health target of at least 30 GiB or 15% free, whichever is higher.

Match the UTC `at` value in the latest report with a `worktree-caches` history entry. Check `incomplete` first. A partial sweep can have successful deletions and zero failed unlinks. The host summary and history flag a partial pruned run with `failures["worktree-caches"] = "scan-incomplete"`. Skipped runs keep their skip reason. If writing history fails, the latest file can exist without a matching history entry. Check the host log and the previous success marker in that case.

| Field | Unit and meaning |
| --- | --- |
| `scan.exclusions` | Distinct checkout identities kept in the first inventory. Each appears once under `stale-gitdir`, `main-checkout` or `protected-group`, in that order of precedence. |
| `scan.blockers` | Failure events by phase. For example, `discovery` means an incomplete inventory and `source-walk` means a failed source inspection. Any blocker prevents a new success marker. |
| `scan.queued` | Shortlisted root caches before the eight-slot limit. |
| `pressure.considered`, `planned`, `deleted` | Root caches inspected, proven eligible, and fully removed. Preview records eligible roots without deleting them. |

For example, ten queued roots can yield eight inspections. Check the remaining roots against `pressure.deferred` and the private worktree rows. A zero plan with `ordinary-incomplete` requires checking the blockers. A zero plan with `below-threshold` means the volume had enough free space. Compare `availableBefore` and `availableAfter` in GiB by dividing bytes by 1,073,741,824. Count `pressure.allocatedBytes` once within `freedBytes`.

Create `artifact-retention/worktree-pressure.disabled` to stop early cleanup while keeping the ordinary rules and sibling protection. Either shared disable file above stops both passes. Remove the corresponding file to resume. A failed refresh, interruption, partial removal or report failure leaves the successful marker unchanged. The next run checks remaining files again under the same lock. It gives no credit for earlier unlinks. Rebuild missing caches as needed. There is no automatic restore or database migration.

For rollback, keep sibling protection, review the revert in a PR and publish the bundle and scripts together under a higher unused version through the normal dist workflow.

The offline rebuild tests also need npm, python3, uv and uvx with Python 3.12 and mypy 1.19.1 available offline, plus the system SQLite CLI on macOS.
