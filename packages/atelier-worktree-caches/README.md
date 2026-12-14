# Atelier Worktree Cache Retention

This local extension supplies the bounded worktree cleanup runner for Atelier Extension SDK 1.18 and later in the 1.x series. Enable it on the host that runs cleanup to provide the daily job and private `diskCleanup.pruneWorktreeCaches` RPC. Current cores provide a fresh ownership snapshot through `host.worktreeOwners()`. On worker hosts, the snapshot comes from the coordinator and the worker never reads its local database for ownership. The extension expands `~/` paths using the worker's home, merges co-owners conservatively, and passes a private manifest to the cleanup child through `--owners-file`. A missing snapshot returns `skipped: { 'worktree-caches': 'refs-unavailable' }` without launching a child or advancing the daily marker. The last-run marker, latest report and retention history remain under the host data directory.

The optional host contract is `worktreeOwners(): Promise<{ version: 1, generatedAt: number, repositories: string[], owned: Array<{ path: string, state: 'active' | 'finished', finishedAt: number | null, taskIds: string[] }> } | null>`. `generatedAt` carries the snapshot freshness time; the manifest's `dataDir` matches the child's `--data` argument. The core owns the request lifetime and releases it after reading the snapshot. Each child receives its own private manifest, removed when the child exits or fails.

For older cores without `worktreeOwners`, the extension sends a private `--owners-request` instead. `bin/worktree-owners.mjs` retains the legacy SQL fallback: the standalone child reads the file-backed host database through a read-only `node:sqlite` connection and one transaction, including historical ownership outputs, task completion times and active visits. Both paths use `manifestFromOwners` for worker-local path normalization and co-owner merging.

Worktrees under the home checkout, the stable checkout, the data directory, `~/Documents/Codex` and `~/Library` are never touched. A profile package can name more such directories for `atelier-worktree-caches`: `{"excludedRoots": ["~/<dir>", "/absolute/dir"]}`. The daemon reads it on each run and writes the roots into the ownership manifest as `extraExcludedRoots`.

Both daemon and standalone cleanup acquire a separate SQLite transaction lock before inspecting worktrees and hold it through report writing. Concurrent callers skip with `cleanup-busy`; process exit releases the lock, including after an interruption. Leave `artifact-retention/worktree-caches.lock.sqlite` in place even after a crash so every caller locks the same file. Dry runs may create this private lock file but write no reports. Invalid ownership fails closed; a missing ownership database also fails closed on the legacy `--owners-request` path. Incomplete runs do not advance the daily marker. Ownership that expires during inspection stops further deletion.

The CLI runs independently with a valid ownership manifest. After linking the npm command, use:

```sh
atelier-worktree-caches --dry-run --json --owners-file /absolute/path/worktree-owners.json
```

For an extension archive unpacked directly by the daemon installer, run `node <extension-directory>/bin/worktree-caches.mjs` with the same arguments. The optional `--data DIR` defaults to `ATELIER_DATA` or the standard Atelier data directory. Dry runs create no retention report or marker. A preview can fetch remote tracking refs to check ancestry. This standalone command previews ordinary cleanup only.

The CLI includes the same read-only process scan, non-following filesystem removal and retention report helpers used by Atelier's artifact retention. It shares the existing `artifact-retention/disabled` and `artifact-retention/worktree-caches.disabled` files.

Build the bundled entry with `npm run build`. The integration tests use the Atelier checkout's Vitest and isolation harness, with standalone Node 22.13+ for built-in SQLite (Electron omits `node:sqlite`). The service also launches standalone `node` from PATH when hosted by Electron; a missing or unsupported runtime fails closed. Run the integration tests from the `atelier-extensions` repository root:

```sh
ATELIER_CORE_ROOT="$HOME/atelier" node "$HOME/atelier/node_modules/vitest/vitest.mjs" run --config packages/atelier-worktree-caches/vitest.config.mjs
```

## What version 1.5.0 protects

Before planning or deleting a cache or a whole worktree, the runner checks other worktrees with the same job name in the same project. It matches Git registrations, submodule checkouts and the project's on-disk layouts. A peer can block deletion but cannot supply ownership. The report uses `sibling-veto` for a group with an active, locked, excluded, dirty, busy, unowned or unverifiable peer. Unrelated projects can reuse the same name.

The runner identifies main checkouts before walking source files. A main checkout remains protected even when it appears only in an ownership record. An external linked checkout with a missing common Git directory stays protected along with every related layout and alias. The runner can continue elsewhere only when it can verify the missing directory and bound the affected paths. Unreadable ownership or an unknown alias boundary stops all deletion. An incomplete repository list blocks early cleanup across the host. Independent ordinary cleanup can continue if the affected paths are known.

Git registrations protect peers under both the registered name and the physical directory name within the declaring project. For missing owner paths, the runner rechecks the existing ancestor and the first missing component before planning or deleting anything. A new alias can change ownership anywhere on the host, so the runner stops and requires a fresh scan.

Ordinary cache cleanup waits 24 hours after the later of task completion or source/Git activity. A lone unowned worktree needs 48 hours. Ordinary removal of a complete worktree requires seven days and Git proof that the remote can restore it.

## Early cleanup at 10% free space or less

| Caller | Ordinary cleanup | Early cleanup |
| --- | --- | --- |
| Real disk check with coordinator ownership | Apply | Apply when still at least 90% used |
| Host dry run with coordinator ownership | Preview | Preview at the same threshold |
| Host apply, daily job, standalone CLI or legacy SQL | Existing mode | Off |
| Simulated disk check | Existing simulation | Off |

To preview both passes on a worker, use the coordinator’s private `diskCleanup.pruneWorktreeCaches` call with `{"workerId":"example-worker","dryRun":true}`, replacing the example with the ID from `workerHosts.list`. On the worker itself, omit `workerId`. The host supplies the ownership snapshots. Preview can fetch tracking refs. The next real disk check decides eligibility again.

An incomplete ordinary sweep blocks all early cleanup. The worker checks its data volume again before and after each early target. It stops when free space rises above 10%. Both the initial coordinator snapshot and one refresh must be current and agree on the group. Each task must be finished or canceled. A reopened task, a busy checkout or conflicting ownership keeps the group. Preview leaves the worktrees and retention records alone.

The runner has eight inspection slots per run. Each root cache, compiler directory and checkout counts separately, including required peer inspections and rejected targets. When the queue includes a webpack directory or a checkout, the runner orders groups by oldest activity and path, rotates the starting group every 30 minutes and defers groups that cannot fit in full. A run with only the original cache types keeps the oldest-first order.

### After 12 idle hours and before 24 hours

The runner checks ignored caches on the data volume. It requires clean Git state, quiet peers and caches, and a verified local inventory. A proof failure keeps that target. The runner never executes a project's rebuild commands.

| Root | Evidence | Rebuild from the worktree |
| --- | --- | --- |
| `.venv` | Tracked Python project and uv lock, uv metadata, installed distribution records and complete bootstrap scripts matching known uv templates (unknown or edited scripts keep the environment) | `uv sync --frozen` |
| `.mypy_cache` | Tracked Python project, mypy tag and recognized JSON or SQLite cache | Run the project's mypy check |
| `node_modules` | Tracked npm manifest and lock, installed lock, matching package archives and bins | `npm ci` |

The runner can also remove one verified compiler directory at a time under `.next/cache/webpack/`. It checks only `client-production`, `server-production` and `edge-server-production`. The tracked npm manifest and lock must agree on Next.js and the project must declare a Next build. Each index must reference the exact set of uncompressed numbered packs. A protected dependency can remain while a verified compiler directory is removed. Other builds and the parent `.next` stay in place during early cleanup.

### After 24 idle hours and before seven days

Ordinary cleanup checks dependencies and build caches first. The runner then considers removing the checkout if it has no same-job peers, cache targets, local changes, ignored files or extra directories. A preview that plans cache removal leaves the checkout for another pass. Git removes an eligible checkout without force and keeps its branch.

For both webpack and checkout removal, the repository must register the checkout directly inside its real `.worktrees` directory. The ownership snapshots must link the checkout itself to a finished or canceled task. Each checkout and peer needs a local branch. The runner fetches from `origin`, checks the remote's current default branch and verifies that its history contains each exact commit. An offline remote, a feature branch alone or a squash with different ancestry leaves the target in place.

## Inspect a run or stop early cleanup

Under the worker's data directory, open `artifact-retention/`. It holds `worktree-caches-latest.json`, `history.jsonl`, `worktree-caches-last-run.json` and the disable files. Check the loaded package version and match the host log and marker to a real disk check. In the latest report, read `domains["worktree-caches"].pressure`. In history, read `pressure`. This optional summary describes a subset of the sweep. The total already includes its deletions and allocated-byte estimate. Compare signed available-space changes separately for each interval. A null space reading means unknown. If the initial or final reading is missing, the runner records a `volume` blocker and retains the completed deletion totals. Compute a change in free space only when both readings are present. APFS shared extents and concurrent writers can make these changes differ from allocated bytes. The 90% trigger is independent of the health target of at least 30 GiB or 15% free, whichever is higher.

Match the UTC `at` value in the latest report with a `worktree-caches` history entry. Check `incomplete` first. A partial sweep can have successful deletions and zero failed unlinks. The host summary and history flag a partial pruned run with `failures["worktree-caches"] = "scan-incomplete"`. Skipped runs keep their skip reason. If writing history fails, the latest file can exist without a matching history entry. Check the host log and the previous success marker in that case.

| Field | Unit and meaning |
| --- | --- |
| `scan.exclusions` | Distinct checkout identities kept in the first inventory. Each appears once under `stale-gitdir`, `main-checkout` or `protected-group`, in that order of precedence. |
| `scan.blockers` | Failure events by phase. For example, `discovery` means an incomplete inventory and `source-walk` means a failed source inspection. Any blocker prevents a new success marker. |
| `scan.queued` | Root caches and compiler directories queued before the eight-slot limit. |
| `pressure.considered`, `planned`, `deleted` | Caches and compiler directories inspected, eligible and fully removed. Preview records eligible targets without deleting them. |
| `domains["worktree-removal"].merged` | Early checkout counts for `considered`, `planned`, `deleted`, `failed` and `deferred`, with checkout reasons in `reasons` and cache reasons in `cacheReasons`. History carries this breakdown under `merged`. |
| `plannedWorktrees`, `removedWorktrees` | Host summary counts for whole checkouts across both passes. These already contribute to the host's overall planned and deleted counts. |

For example, six compiler directories and two clean checkouts can fill one run. Check `pressure.deferred` for remaining caches and `merged.deferred` for remaining checkouts. A checkout-only run can report `no-candidates` for caches and still remove a worktree. A zero plan with `ordinary-incomplete` requires checking the blockers. A zero plan with `below-threshold` means the volume had enough free space. Compare `availableBefore` and `availableAfter` in GiB by dividing bytes by 1,073,741,824. Count `pressure.allocatedBytes` once within `freedBytes`.

Create `artifact-retention/worktree-pressure.disabled` to stop early cleanup while keeping the ordinary rules and sibling protection. Either shared disable file above stops both passes. Remove the corresponding file to resume. A failed refresh, interruption, partial removal or report failure leaves the successful marker unchanged. The next run checks remaining files again under the same lock. It gives no credit for earlier unlinks. Cache contents have no backup.

To restore an early removal, save the matching entry in `domains["worktree-removal"].deleted` from the latest report before the next run replaces it. Use its `name`, `branch` and `head`. For example, from the declaring repository, compare `git rev-parse refs/heads/orchard` with `head`. If they differ or the record is unavailable, leave the branch intact and confirm the commit with the task owner. If they match, run `git worktree add .worktrees/orchard orchard` for that example path. In that checkout, restore dependencies from the lockfile with the command in the table. For a Next.js project, run its normal production build to recreate the packs.

## Maintainer checks and rollback

For rollback, keep sibling protection, review the revert in a PR and publish the bundle and scripts together under a higher unused version through the normal dist workflow.

The offline rebuild tests also need npm, python3, uv and uvx with Python 3.12 and mypy 1.19.1 available offline, plus the system SQLite CLI on macOS.
