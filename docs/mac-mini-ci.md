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

Each main push starts **Prepare public distribution** on a GitHub-hosted runner. It has read access, builds and tests the packages, verifies the staged tree and uploads it for seven days. The separate **Public distribution** workflow rebuilds the same commit, requires an exact match to the private scan's output fingerprint and checks that main is still current before publishing. Only its final job can write the distribution branch. Unchanged output keeps the previous commit.

The Mac mini uses a separate launch agent to check the current main every three minutes. It verifies repository identity and the hosted run, scans a clean checkout and its downloaded output as data, then dispatches **Public distribution** with the checked revision and digest. It runs only the reviewed scanner installed outside the checkout. It never installs or executes packages from an incoming release. The private Actions runner stays restricted to private repositories. Signing out of the Mac or locking access to the GitHub CLI credential can delay this step.

### Install and recover the scanner

From a reviewed checkout on the Mac mini, run `bash tools/install-auto-dist.sh --publish` as the signed-in user. It requires Homebrew Node, Git and GitHub CLI with access to read artifacts and dispatch the workflow, plus the core scanner and vault described above. Reinstall after reviewing scanner changes. The scanner never updates itself.

Inspect `launchctl print gui/$(id -u)/ai.atelier.public-dist` and the logs under `~/.local/share/atelier-public-dist`. To check the current candidate without dispatching, run `~/atelier/node_modules/.bin/tsx ~/.local/share/atelier-public-dist/auto-dist.mjs --check` in the signed-in session. A failed build or scan leaves the previous release intact. Rerun **Prepare public distribution** on main for a missing or expired artifact. The scanner stops after three failed publication attempts for one commit. Resolve the error and rerun the failed workflow. To stop automatic dispatch, run `launchctl bootout gui/$(id -u)/ai.atelier.public-dist` and remove its LaunchAgents plist.

For manual recovery, review the current main, run the repository checks in a clean trusted Mac mini checkout and obtain the exact source and output fingerprints with `node tools/public-dist.mjs`. Dispatch **Public distribution** on that same main with those inputs. Never supply a fingerprint from an unscanned tree.
