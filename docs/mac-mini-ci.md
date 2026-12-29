# Mac mini CI

The private `RIDCorix/atelier-extensions` repository uses its own runner, `youngray-atelier-extensions-dist`, with
labels `self-hosted`, `macOS`, `ARM64`, `atelier-extensions-dist`. The existing TestFlight runners are separate services
and workspaces. This runner accepts only the `dist.yml` workflow on `main`, triggered by push or workflow_dispatch.
PRs, fork repositories, public repositories, other workflows and dispatches on other refs are refused before checkout
by a host-installed job hook as well as by the workflow's job condition. Do not add PR triggers to this runner.

## Host installation

Use the official macOS ARM64 actions/runner release and verify its archive SHA-256 against the GitHub release asset
digest before extraction. Install under `~/.local/share/atelier-extensions-runner` with owner-only directory permissions.
Register a repository runner using a short-lived registration token supplied to `config.sh` as the
`ACTIONS_RUNNER_INPUT_TOKEN` environment variable, never an argument or stored file. Use a clean service environment
(HOME, USER, PATH, TMPDIR, LANG), not an agent's task environment. Do not use `--replace` on an existing registration.

Copy the reviewed `tools/ci-policy.mjs` to `~/.local/share/atelier-extensions-ci/ci-policy.mjs` (outside the runner
application and checkout). Install `job-started.sh` in the same directory:

```sh
#!/bin/bash
set -eu
exec /opt/homebrew/bin/node "$HOME/.local/share/atelier-extensions-ci/ci-policy.mjs"
```

Make the hook executable and set the absolute `ACTIONS_RUNNER_HOOK_JOB_STARTED` path in the runner's `.env`.
Install and start the dedicated launch agent with `./svc.sh install` and `./svc.sh start`. Check both `./svc.sh status`
and the repository runners API for online/idle status. Restart only this service after updating its hook or environment.
Its registration and authentication files remain owner-only. Never copy credentials from another runner.

Required host tools are Homebrew git and node, `~/.local/bin/agent-resource-guard`, and the installed Atelier checkout
at `~/atelier` with its `node_modules/.bin/tsx`. The workflow uses `.nvmrc` for its build Node version. All heavy steps
run through the resource guard. A resource refusal fails the job; resolve host admission and rerun the workflow rather
than polling, bypassing the guard or taking the Simulator lock. The job has a 40-minute timeout.

## Sole publisher and secret scanning

Set `~/Library/Application Support/atelier/extensions-dist/config.json` to `enabled: false`, preserving its other
fields. Acquire the existing `extensions-dist/lock` before switching, and refuse the switch if a local publication is
running. Keep its state, backups and existing dist history. The daemon updater can still check the disabled publisher;
it must not publish this repository. Both the runner hook and workflow refuse an enabled or malformed configuration.
This replaces the local-publisher path introduced in PR #8; do not re-enable it alongside CI.

The scan adapter reuses the installed core's `readTerms`, `parseTerms` and worker scanner. It scans tracked source files
and staged `out`, preserving any host-configured line exceptions. `FORBIDDEN_TERMS` comes from the Atelier project's
vault (global fallback), stays in memory, and never enters arguments, environments or logs. Missing/unreadable/empty
terms, a hit, worker failure or timeout stop publication. CI reports a generic failure, not matching text or filenames.
After staging and before merging, run `npm run scan` locally to see the same adapter's `--report` output
(`file:line: forbidden term #N`), which hides the filename if the name itself matches a term.
Keep the installed core scanner available when updating the daemon; there is no bypass if it is absent.

## Publication and recovery

GitHub concurrency group `dist` serializes workflow runs without canceling an active publication. The publish step
uses a fresh temporary worktree, checks immutable versions against the current remote dist, copies only staged output,
and pushes without force. Failure to read the remote is an error, never interpreted as an empty branch. Another writer
advancing dist fails the run; rerun after resolving ownership. Interrupted temporary worktrees cannot be reused by a
later run. Normal completion and exceptions remove the worktree. GitHub cleans its job temp directory separately.

Do not publish dist by hand. After Review merges the PR, retain the workflow URL, online runner status, source SHA,
dist SHA and `Source-Commit` trailer. Check the shared editor merge is an ancestor of the source. A run with unchanged
output deliberately has no new dist commit: retain that run's source SHA and the previous matching content commit.
The parent task performs installation, activation and edit/save/reopen acceptance; a CI pass is not that acceptance.

Official runner documentation: [service installation](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/configure-the-application)
and [job hooks](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/run-scripts).

## Test selection

Run `npm run test:affected` after fetching main and dist. The default base is the source recorded on origin/dist so skipped or canceled pushes remain covered. Pass `-- --base <sha>` for a local checkout without the dist ref, and `-- --list` to inspect the plan. The selector checks package sources, workspace and shared consumers, lock changes and the associated repository tests. A missing or divergent base stops publication. Stage, scan, verification and immutability checks still cover the complete distribution.

Both push workflows use that selection. The hosted nightly workflow runs `npm test` in the Taipei 01:00–06:00 window and never publishes.

## Public repository

Each main push starts **Prepare public distribution** on a GitHub-hosted runner. It has read access, builds and tests the packages, verifies the staged tree, starts each staged package once and uploads the separate `staged` and `sql-list` artifacts for seven days. Only `staged` contributes to the distribution fingerprint. The separate **Public distribution** workflow rebuilds the same commit, repeats the start check, requires an exact match to the private scan's output fingerprint and checks that main is still current before publishing. Only its final job can write the distribution branch. Unchanged output keeps the previous commit.

The Mac mini uses a separate launch agent to check the current main every three minutes. It verifies repository identity and the hosted run, scans a clean checkout and its downloaded output as data, checks SQL against the running coordinator, then dispatches **Public distribution** with the checked revision and digest. It runs only the reviewed scanner installed outside the checkout. It never installs or executes packages from an incoming release. The private Actions runner stays restricted to private repositories. Signing out of the Mac or locking access to the GitHub CLI credential can delay this step.

### Start check

`npm run check:start` (`tools/start-check.mjs out`) activates every staged SDK package with a server entry in its own process, as the daemon does at start for background packages and on first use for the rest. It copies each package out of the checkout and calls `activate(context)` with a host that enforces the daemon's rules: activation is synchronous and registers every declared contribution. `openStore()` returns a fresh SQLite file. Other host services return nothing. A throw, a missing shipped file, an asynchronous `activate()`, an unregistered contribution, or no report within 60 s fails the build, for example `blocked atelier-outbox@2.31.0 start failed: <message> (at createQueue (queue.cjs:65:6))`. A failed prepare run is never dispatched, and a failed rebuild never publishes.

Prepare runs the check with the SQL recorder, so statements a package issues while starting join the `sql-list` inventory. The production SQL check then covers them, including PostgreSQL statements that core has not admitted. SQLite alone accepts those. The check runs candidate code, so it runs only on hosted runners and in `npm run check:sql`, never on the Mac mini scanner.

### SQL checks

In a trusted developer checkout with current `origin/dist`, run `npm run check:sql` after `npm ci` and `npm run build` on Node 22.24 or compatible. It runs affected tests with recording, stages to a temporary directory, runs the start check and checks changed versions against production. It never dispatches or writes the publisher cache. The developer check and installed publisher both read the HTTPS `url` and bearer `token` from `~/Library/Application Support/atelier/daemon.json`. Keep these on the host. The hosted build needs neither.

The inventory contains literal arguments and SQL observed in shipped server files during affected tests. Matches require identical bytes, file and offset. Test fixtures and declared view scripts are excluded. Dynamic calls need tests that exercise the actual bundled code, including plan and WebAssembly paths. Cover each variant, since observing one argument cannot establish all possible arguments. The owner metrics test supplies a typed slot for a host-provided query that only the coordinator expands.

The parser skips calls without arguments and calls with object, array, function, number or regex literals as their first argument. Tests can identify a RegExp receiver or a non-string argument. These observations never cancel SQL seen at the same site. For another verified non-SQL helper, review an entry in `tools/sql-exempt.json` with `package`, shipped `file`, exact `call` text and a `reason`. Only unresolved sites with no statements qualify. Remove stale entries or the build fails. The installed scanner reads the file from the clean scanned checkout and validates exemption claims independently.

The installed scanner recomputes the static inventory and digest, then checks each changed package against its published version. It caches successful inventories outside the checkout under `~/.local/share/atelier-public-dist/sql`, keyed by the package fingerprint. Only exact published bytes qualify. On a cache miss or an incompatible inventory it parses the published server files as data. This recovers old literals and unresolved sites, but cannot recover previous test recordings. A recorded statement may therefore count as new even if its call site already existed.

Only statements new to a changed version go to the coordinator, in batches of at most 16. A release with no new SQL makes no coordinator request. Core checks approvals and catalog rights, using a rolled-back PostgreSQL planning check only for approved SQL whose dependencies are unclear. It never runs the submitted operation.

- `blocked` means a new statement was refused, could not be checked, lacks a table, required column or operation right, or a call site newly lacks verification. Ship the required reviewed core and schema first, use permitted SQL, or cover the shipped call in tests. A missing or invalid inventory also blocks. Required checks fail closed on connection errors, SQLite or an invalid response. Restore access or rerun **Prepare public distribution** as needed.
- `existing` summarizes inherited unverified calls in one line per affected package. Existing SQL is neither sent nor reported. Sites are matched by file, call expression and occurrence, so a line shift alone is harmless.
- A block leaves the three dispatch attempts untouched. Each three-minute poll checks again. Keep the separate local publisher disabled. Stop the launch agent as described below to turn off automatic publication.

### Install and recover the scanner

Roll out the production core with `extensions.checkSql` and its catalog query first. Verify it on the intended PostgreSQL workspace. Pause the previous agent before merging the hosted changes. Wait for a successful prepare run with both artifacts. In a reviewed Mac mini checkout run `npm ci --ignore-scripts` for the locked TypeScript parser, then `bash tools/install-auto-dist.sh --check` as the signed-in user. Verify the rehearsal in the logs before running `bash tools/install-auto-dist.sh --publish`. It requires Homebrew Node, Git and GitHub CLI with access to read artifacts and dispatch the workflow, plus the core scanner and vault described above. Reinstall after reviewing scanner changes. The scanner never updates itself.

Inspect `launchctl print gui/$(id -u)/ai.atelier.public-dist` and the logs under `~/.local/share/atelier-public-dist`. To check the current candidate without dispatching, run `~/atelier/node_modules/.bin/tsx ~/.local/share/atelier-public-dist/auto-dist.mjs --check` in the signed-in session. A failed build or scan leaves the previous release intact. Rerun **Prepare public distribution** on main for a missing or expired artifact. The scanner stops after three failed publication attempts for one commit. Resolve the error and rerun the failed workflow. To stop automatic dispatch, run `launchctl bootout gui/$(id -u)/ai.atelier.public-dist` and remove its LaunchAgents plist.

For manual recovery, restore the prepare artifacts and the installed checks. Run the installed `auto-dist.mjs --check` on the current main, then resume the agent. If the agent must stay stopped, run `~/atelier/node_modules/.bin/tsx ~/.local/share/atelier-public-dist/public-dist.mjs` in the signed-in session. It runs the same checks as `--check` and prints `source=… output=…` only when they pass, for **Public distribution**. A failed or pending check prints no inputs. Direct dispatch with inputs from elsewhere skips the scan and SQL check. Only the rebuild's start check still runs.
