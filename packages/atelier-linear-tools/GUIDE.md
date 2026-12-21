# Linear → Atelier issue import

Bring the Linear issues assigned to one account into Atelier, once each, and
leave a binding behind so a later run can tell what it already handled.

## What decides what

The importer routes new deliveries
through the daemon's `chat.routeInitial`, which is the same Spark classifier
the overlay's first message goes through: Spark picks `chat` or `workflow`, the
project, and the workflow. The importer only supplies context and then records
the outcome. That is deliberate — an import that forced one workflow onto every
issue would be a bulk task-creation script wearing a router's clothes.

`chat.routeInitial` used to be desktop-only, because the desktop must not write
planner rows into its local compatibility database. Inside the daemon there is
no second database to protect — it *is* the planner — so the daemon serves the
procedure with a local planner authority, and the desktop still refuses it.

## Idempotency

`external_links` binds `(source, external_id)` — the Linear issue **UUID**, not
`TKT-1234` — to the task or conversation the import produced, plus the project,
the workflow, and a per-issue routing detail blob. The pair is unique, so:

- a re-run asks `external.links` for the batch it is holding and skips anything
  already bound;
- a run interrupted halfway is resumed by running it again;
- `outcome: 'skipped'` records an issue an import decided not to act on, so a
  gap in the planner is still a decision with a trace.

Renaming an issue, moving it between Linear projects, or reassigning it does not
create a second task: the UUID is what the binding keys on.

Task notes carry the description and any evaluation checklist. The router keeps the issue
facts, and stage prompts and task chats get a `Tracker:` line built from the link
in the daemon.

## Shared evaluation evidence

With one allowed project, the importer checks generated evaluation reports against
the full assigned issue snapshot and links created earlier in the batch. A matching
LangSmith organization, project and run in the same workspace, team, Linear
project and account can extend a single active task. The importer follows explicit
cancellation handoffs within that project. Different owners, missing source
reports, closed work without a live successor, unapproved workflows and incoming
tickets with known blocking relations use normal routing.

The task receives a verified document for each extra report, including its URL and
all acceptance cases. Review each case independently before closure. The importer
records an evidence-only binding with the owner task ID and page key in its detail.
The primary ticket keeps its status sync. Additional tickets require separate
acceptance and receive no automated completion comment or state change.
An edited handoff page stops the import for reconciliation without overwriting it.

## Report source and priority

Reports from Gleap (also called Gleep) are always urgent. Customer and BM reports
from Slack are high. The daemon applies this before scheduling, including direct
creation, mobile calls, later edits, tracker bindings and derived child tasks.

Snapshot exporters may supply `reportSource` on an issue: `gleap`,
`slack_customer` or `slack_bm`. Direct creation and `chat.routeInitial` accept the
same field; `externalSource.reportSource` carries it with the Linear binding.
Only set it from the original report or a confirmed reporter role. A Slack URL,
channel name, an ordinary engineering report or a casual service mention alone
does not establish customer/BM provenance.

Older data is reconciled on startup from the existing Linear/Gleap sync title
convention (`[123] ...` on the original linked issue), actual Gleap report URLs
under `app.gleap.ai` or `app.gleap.io`, or a Slack permalink with an explicit
`[BM]`, `[客戶回報]`, `BM 在 Slack 回報`, `客戶在 Slack 回報` or
`Source: Slack customer report` attribution. For records
without that evidence, an exporter must provide the confirmed source; the daemon
does not guess the reporter's role. Sources are stored on tasks and tracker links,
survive note/title edits and partial reimports, and cannot be erased by lowering
priority. Gleap takes precedence if both kinds of source are discovered.

## Creating Linear issues from existing work

Use the host helper for an issue owned by an existing task or conversation:

```bash
node "$ATELIER_DATA/extensions/atelier-linear-tools/linear-create.mjs" --input request.json
```

The request contains `teamId` (the Linear team UUID), `title`, `description`, a
stable `requestKey` identifying this finding, and exactly one of `taskId` or
`conversationId`. Optional fields are `priority`, `stateId`, `linearProjectId`
and `labelIds`. Pass the current task ID for its own issue, including from a
task-bound conversation. A standalone chat uses its conversation ID. A separate
prerequisite needs its own task; binding it to the dependent would hide work.

The helper verifies the origin and resolves the account (`--assignee-email`, else
`linear.email` in [identity.json](README.md#configuration)), then derives
a stable version-4 issue UUID from the team, origin and request key (Linear
rejects other versions). Before calling
Linear `issueCreate`, it reserves that UUID in `external_links`. Linear assigns
the human-readable `TKT-…` number later; the reservation is already visible to
the importer when the issue first appears in Linear. After reading the issue
back, the helper fills in its number/URL and binds the original task or chat.
Use the project's own blocking-relation procedure for prerequisites; the helper does not invent dependencies or complete work.

Pending reservations use `outcome: skipped`, with their origin and request
digest in `detail`; the top-level task/chat IDs remain null until publication
is verified. Imports skip them while dependency refresh and status writeback
ignore them. Concurrent reservations for the same task cannot create a second
issue. An importer cannot overwrite a reserved owner, including when its batch
was read before the reservation.

On any failure, retain and rerun the **same request file and key**. Read failures
are not absence: no new issue is posted until the existing UUID can be checked.
A timeout after publication is reconciled by reading that UUID, then finishing
the binding. Do not delete the reservation, change the key or recreate through
the generic Linear tool. Changed content or a conflicting owner requires
reconciliation of the existing issue. Existing issues are not automatically
backfilled or canceled by this helper.

Requests first reserved under the earlier version-5 UUID were rejected by
Linear and never published. Rerunning the same request file retires that
pending reservation and claims the new UUID in one daemon write
(`linearCreateSupersede` capability); a published or differently bound legacy
reservation stops the run for reconciliation. Linear validation messages are
included, redacted and truncated, in the helper's error.

An imported standalone chat is also created and bound atomically before its
first turn. If starting that turn fails, retain its attempt record and resume
the existing conversation; do not create a replacement chat.

## Running it

```bash
# From a snapshot an agent session exported over the Linear MCP connector
node "$ATELIER_DATA/extensions/atelier-linear-tools/linear-import.mjs" \
  --snapshot /path/to/linear-snapshot.json \
  --assignee-email sam@example.com \
  --allow-project <project id> \
  --allow-workflow <workflow id> \
  --allow-workflow <another workflow id> \
  --dry-run

# Unattended, once the daemon host holds a Linear token
node "$ATELIER_DATA/extensions/atelier-linear-tools/linear-import.mjs" --assignee-email sam@example.com ...
```

- `--assignee-email` is the scope; `--workspace`, `--team` (of issues that carry none) and
  `--product` are named in the routing message. Each defaults to `linear` in
  [identity.json](README.md#configuration), and a missing one stops the run before any call. The account is resolved from Linear's own
  user records and matched by id **and** email; a display name is never enough,
  because two people can share one and a rename would silently change what an
  unattended run imports.
- Issues in a `completed`, `canceled`, or `duplicate` state are never imported.
- `--allow-project` / `--allow-workflow` are the safety rail: if Spark routes an
  issue outside them, the run stops on that issue instead of scattering work
  across the planner. The issue that tripped the rail is left unbound, so the
  next run retries it.
- `--limit` bounds a run; selection is oldest-first, so a limited run and its
  continuation cover the backlog in a stable order.
- Every run appends a JSONL trace (`--trace`, default
  `<dataDir>/linear-import-traces/linear-import-<timestamp>.jsonl`) with one line per issue plus a
  `run_start` / `run_end` pair.

## Snapshot format

`--snapshot` takes `{ "users": [ … ], "issues": [ … ] }` (or `assignee` instead
of `users`). The user record is required: without it there is nothing to verify
the assignee id against. Each issue needs `uuid`, `id`, `title`, `description`,
`url`, `status`, `statusType`, `assigneeId`, `assigneeEmail`, `createdAt`, and
optionally `project`, `team`, `labels`, `priority`, `dueDate`, `reportSource`.
When exporting with an agent, read the linked original report to confirm whether
it is from Gleap, a customer in Slack or a BM in Slack; preserve the evidence in
`description` and set `reportSource` as described above. Leave it absent if the
reporter role cannot be confirmed.

Snapshots also carry `dependencySnapshot: { dependencies, externalStates }`.
Each dependency row is `{ externalId, blockerExternalIds: [...] }`: the complete
incoming blocking set, including an explicit empty array when there are none.
Each state row is `{ externalId, completed, externalKey?, title? }`; include the
target and every blocker, with `completed: true` only for Linear's completed,
canceled or duplicate states. Cover every new issue in the selected batch and
every existing task-linked issue, including issues no longer assigned to the user.
Missing rows are rejected rather than interpreted as removed dependencies.
Baseline-only runs need no dependency snapshot and do not change dependencies.

The snapshot path exists because an agent session can read Linear through the
MCP connector while the daemon host holds no Linear token at all. The live path
(`LINEAR_API_KEY`) is the same import with the fetch inlined, and is what an
unattended schedule would use.

## Automating it

Nothing here schedules itself. A scheduled run needs two things that are not the
importer's to decide: a `LINEAR_API_KEY` on the daemon host (or an agent session
that re-exports the snapshot), and the user's call on how often to sync. Wire it
up with the managed-script API or an autopilot schedule that runs exactly the
command above; the `external_links` bindings make repeated runs safe by
construction.

### The product name and import holds

The daemon decides from the routing message whether an extension's import hold applies, and such a hold matches on
the product name in it. `--product` / `linear.product` must be the name the hold knows: another name is not held.

### Guarded automation and uncertain retries

Always supply the project/workflow allowlists for an unattended import. They are
passed to `chat.routeInitial`, which filters candidates and validates the
selected scope **before** creating a task or starting a chat. Scoped model
failures stop rather than falling back to an unrelated chat. Snapshot pages
are deduplicated by UUID and unknown states are not interpreted as open.

Before a mutating request, the CLI creates an exclusive per-issue attempt file
under `~/Library/Application Support/atelier/linear-import-attempts` (override
with `ATELIER_IMPORT_STATE_DIR` only for isolated tests). It removes the marker
only after the external link is recorded. Concurrent runs on the same host and
retries after an uncertain network/process failure stop on that marker instead
of creating another task/chat. Reconcile the daemon task notes, initial chat
message and external link before manually removing an unresolved marker. A
successful external link continues to be the authoritative deduplication key.
Use the daemon host for all scheduled imports so their attempt state is shared.

## Blocking dependency synchronization

Every ordinary run refreshes dependencies for existing task links as well as
new issues. Already-imported, reassigned and closed issues remain in this sync;
`--limit` only limits new imports. Live reads paginate both `relations` and
`inverseRelations` completely. Only `type: "blocks"` participates: the relation's
`issue` blocks its `relatedIssue`. Related, duplicate and parent relationships
do not imply blocking. An unavailable issue, unknown state or failed/malformed
page stops the run before publishing any partial dependency snapshot.

Before routing new work, the importer calls `external.syncDependencies` with
the complete incoming sets and observed external states. The daemon retains
unresolved blocker UUIDs and owns only the edges created by this sync; manual
dependencies remain intact. Completed external blockers release those owned
holds; reopened blockers restore them on the next read. `externalSource` on
`chat.routeInitial` binds the task before its first scheduling attempt, and
`external.recordLink` reconciles newly available endpoints. This avoids a new
dependent starting before its blocker has been imported. Dependency-bearing
issues cannot silently become an immediately running standalone chat.
An issue already imported as a chat that later blocks an open task becomes a
task in the dependent's project and workflow on the next sync; its notes point
to the chat. A chat in another project stays a chat and keeps the hold.

Dry runs only read and validate; they do not sync dependencies or route work.
Baseline runs retain their skipped-link behavior without changing dependencies.
The current API bounds a complete sync to 1,000 observed issues and 20 blockers
per issue; oversized input fails explicitly without truncation.

## Starting from now: `--baseline`

`--baseline` binds every currently importable issue as `outcome: 'skipped'`
(detail `skippedBy: 'baseline'`) without routing it. Run it once when an
unattended import is first enabled, so the existing backlog stays with whoever
is working it and only issues assigned afterwards become tasks. To hand one of
the baselined issues to Atelier later, delete its binding or create the task by
hand and record the link.

## Opt-in label and write-back

`--require-label <name>` limits an unattended run to issues a human marked for
it; the rest are skipped as `missing_required_label`. The label is visible to
everyone on the tracker, so its name must not reveal the tooling; set it in
the host wrapper, not here.

`linear-writeback.mjs` moves a linked issue to In Progress when work starts.
Starting and canceling are silent.

### PR review comments

For an active task, writeback moves the issue to In Review and posts one comment
when a finished stage declares a GitHub PR. Use `pullRequestUrl` or `prUrl` at
the top level of the stage output. Both count if present. Put companion PRs in
the top-level `companionPullRequests` array, with one `url` per entry.

```json
{
  "summary": "Depends on https://github.com/example-co/shop_backend/pull/1719",
  "pullRequestUrl": "https://github.com/example-co/shop_backend/pull/1720",
  "companionPullRequests": [{ "url": "https://github.com/example-co/shop_client/pull/1720" }]
}
```

The comment lists the backend PR and then the client PR, each once in first-seen
order. With just the summary, the issue stays In Progress without a review comment.
After an interruption, writeback rebuilds an unsent review comment if the PR list
changed and drops it if no declarations remain. Later reports leave posted comments
unchanged. If the task has already finished at the first check, writeback goes
straight to the completion result.

### Completion and recovery

When work finishes, writeback posts a separate result and moves internal issues
to Done. The comment leads with the final product outcome, then up to two screenshots from the
read-back UAT comment, or recorded comparison/test evidence. Failed and unrun
checks remain explicit; missing evidence is not called verified. UAT comments stay
unchanged. Release-lifecycle-owned tasks use their own final report writer.
Colleagues read those comments, so they are plain progress notes that never
name Atelier, the host, task ids or any other detail of how the work is run.
Customer reports titled `[nnn] …` are never closed by it — the user closes those
after replying to the customer. Phases only move forward, the last one written
per issue and the pending comment UUID/body are kept in
`<dataDir>/linear-writeback-state.json`. Comments are read back before the phase
is committed; an uncertain send is reconciled by UUID instead of posting a duplicate.
Previously completed phases and historical comments are left unchanged. `--since`
keeps old imports from being back-filled.

Schedule both from one host wrapper on the daemon host (launchd, every 5 minutes), with
`LINEAR_API_KEY` read from that host's secret store at run time.
