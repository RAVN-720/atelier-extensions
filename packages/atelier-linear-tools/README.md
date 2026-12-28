# Linear

Creates or links a Linear issue for any Atelier task in a connected project, whatever opened the task (Slack, Asana, a person). It also ships local commands for importing assigned issues, creating a work-linked issue and mirroring task progress back to Linear. Requires Atelier API 1.29 and an administrator for the settings page. [Command and data guide](GUIDE.md)

## 設定 → Linear

- **選擇 Linear API 金鑰** picks the vault item with a Linear personal API key. The connection pins that Linear account; another account's key is refused. The package keeps a handle to the item and reads the value for each call, so a rotated key applies at once.
- Open an account and choose **新增工單規則** to map a Linear team to an Atelier project. Optionally select a Linear project and assignee. The team and project lists use that account’s credential. You can also enter a team key and project ID manually. Leave the assignee blank to assign new issues to the key’s owner.
- Repeat for additional teams, projects or destinations. An earlier single-team connection appears as its first rule. Each rule can be edited, paused or removed separately. Removing a rule permanently deletes its settings and keeps existing issue links.
- **移除連線** permanently deletes this account’s rules and per-task choices. Linear issues, tasks, vault items and other accounts’ settings stay.

## On a task

A task in a connected project shows a Linear section while it is in progress or in the backlog. When multiple rules match, choose the account and source first. Searches and links are limited to the selected team and optional Linear project. New issues use the same destination. Retries stay on the original account and rule.

- **建立 Linear 工單** creates one issue titled after the task. A retry after a lost answer reads the issue back instead of creating another.
- **連結既有工單** takes an issue key of the team; 找相似工單 lists open issues whose title contains the task title. An issue already linked to another task is refused.
- **略過** records that the task needs no issue; 復原 undoes it.

The issue is recorded on the task as its external link and a note. Because Atelier appends that note to the task, an agent already working on it reads it as a follow-up. A finished task shows only the issue it has.

Not available: an automatic mode or phrase rules that create issues for new tasks by themselves, because extensions cannot list a project's tasks or hear about new ones; splitting one report into several issues. Slack 同步 1.6 and earlier kept Linear settings and a review queue per Slack connection; those are not migrated, so set Linear up here again.

## Installation

The package is a standard Atelier extension: the daemon runs its settings page and
task section, and the commands ship inside it. Use Node.js 18.19 or later for the
commands.

```sh
npm run extensions -- install /absolute/path/to/atelier-linear-tools
```

Restart the daemon and check that `/health.extensions` lists the package. Run
the commands from the daemon's data directory (`ATELIER_DATA`, on macOS by
default `~/Library/Application Support/atelier`):

```sh
node "$ATELIER_DATA/extensions/atelier-linear-tools/linear-import.mjs" --help
```

The same directory holds `linear-create.mjs` and `linear-writeback.mjs`. The
`bin` entries remain for an npm prefix install.

## PR review comments

Writeback moves a linked issue to In Review and posts a comment when a finished
stage declares the active task's own PR or a companion PR. A link in the report
text alone leaves the issue in progress. See the [report example](GUIDE.md#pr-review-comments).

From the `atelier-extensions` source root, run the writeback tests with fixtures
and simulated HTTP responses. They need no Linear key or running daemon.

```sh
node --test packages/atelier-linear-tools/test/writeback-*.test.mjs packages/atelier-linear-tools/test/cli.test.mjs
```

For the separate integration suites, set `ATELIER_CORE_ROOT` to the absolute
path of an Atelier checkout with dependencies installed. Run its copy of Vitest
from the same extensions source root.

```sh
"$ATELIER_CORE_ROOT/node_modules/.bin/vitest" run --config packages/atelier-linear-tools/vitest.config.mjs
```

## Configuration

Keep the original `ATELIER_DATA` location. Import and creation read the existing
`linear` block in `identity.json` (rules in Atelier's `docs/identity.md`;
`lib/identity.mjs` applies the same ones). Other blocks in that file are
independent. Flags take precedence for the values they specify.

```json
{
  "linear": { "email": "sam@example.com", "workspace": "acme", "team": "Core", "product": "Acme" }
}
```

Supply `LINEAR_API_KEY` from the scheduler's environment for live Linear
operations. Set `ATELIER_TOKEN` if the daemon requires bearer authentication.
The import and writeback flags and `ATELIER_URL` continue to select the daemon.
Create supports `ATELIER_DAEMON_URL` and `ATELIER_URL`.

Import skips the whole inventory while `<dataDir>/linear-import-policy.json`
holds `{"pauseInventory": true}`. Point `--policy <file>` at another file to
keep a switch stored elsewhere.

## Move an existing scheduled job

Keep the original command flags, data directory, import attempt directory,
trace location, `--since` value and `--state` journal. Install the package
beside the current job and run its existing import or writeback parameters with
`--dry-run` first. Then change the paths in the original scheduler to the
installed `.mjs` files. Keep a single writer for the same run and journal.

Import can resume from existing `external_links` and its attempt files. Create
reuses the same request file and `requestKey` after an interrupted publication.
Writeback uses the original `linear-writeback-state.json` unless `--state` was
supplied, and reads back an uncertain comment using the stored UUID and body.


## Task operations

Connect the account in Settings → Linear. From the task, call `atelier-linear-tools.agent.operations` to list operations and available accounts. Submit `atelier-linear-tools.agent.request` with the account identifier, operation, a unique key for that action and the listed parameters.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. The provider's existing grants still apply. Use `atelier-linear-tools.agent.result` with the returned id for up to 24 hours. If the outcome is uncertain, check the remote state before starting another request.
