# Asana Sync

Imports Asana tasks into Atelier by rules and, per rule, completes the original Asana task when its Atelier task is done. Everything is set up in **Settings → Extensions → Asana 同步**.

## Register an Asana app

Each installation uses its own Asana app. In the [Asana developer console](https://app.asana.com/0/my-apps), create an app and set:

- **Redirect URL:** `urn:ietf:wg:oauth:2.0:oob`. Asana then shows the authorization code on its own page, and you paste it into settings.
- **Permissions:** `users:read`, `workspaces:read`, `projects:read`, `tasks:read`, `tasks:write`. `tasks:write` is used only to complete a task on writeback. An app with full permissions works too; choose 「完整權限（舊應用程式）」 in settings.

Enter the app's client ID and secret in settings. The secret and every account's tokens are stored encrypted on the host and never sent to the page.

## Connect accounts

Each person connects their own Asana account. Click 「連結 Asana」, approve access on Asana, and paste the code back within ten minutes. Reconnecting must use the same Asana user. Disconnecting revokes the grant at Asana and keeps the rules, which stop until the account is connected again.

## Rules

A rule imports the open tasks that match all of these:

- in its Asana project,
- assigned to any of its chosen assignees,
- in any of its chosen statuses (Asana sections), or in any status.

Each matching task becomes one Atelier task in the rule's destination project, through one of the rule's workflows. Every workflow must be active for that project and start with a Codex or Claude step, so the work starts without asking anyone. With one workflow the task uses it; with several, Jev picks one of them. A rule with no chosen workflow (「自動選擇」) lets Atelier route each task the way it routes any new task, among all the project's active workflows; when routing picks none or fails, the task is created without a workflow and counts as `unrouted`. The task then waits for the normal scheduler.

Rules are ordered. When a task matches several enabled rules, the top rule owns it for both import and writeback. If a higher rule could not read Asana this round, the task waits for it rather than going to a lower rule. 「預覽符合任務」 shows which tasks a rule would import, which are already linked and which a higher rule owns, without importing anything.

Every five minutes, and on 「立即同步」, each enabled rule imports up to its limit of new tasks, oldest first. A task is imported once: the claim is saved before routing and checked against the Atelier link afterward, so a restart, a lost response or a concurrent run never creates a second task. A rule that cannot run stops alone; the others continue.

## Writeback

With writeback on, completing the Atelier task marks the original Asana task complete, within seconds. Nothing else in Asana changes. Writeback happens only while the task is still in the rule's workspace and project, the rule is enabled and the rule still uses the account that imported the task. Each task is written once.

## Blockers and parents

Every run refreshes Asana blockers and parents for imported tasks, including completed and reassigned ones. Blockers hold the Atelier workflow until they finish. A parent and child imported into the same project form a task hierarchy. An unreadable task keeps its last known relations. Atelier accepts up to 20 distinct blockers per task; a task with more is skipped until its blockers fit.

## Upgrading from version 1

The version 1 configuration becomes one import-only rule named 「指派給我的工作」 with no chosen workflow, so Atelier keeps choosing each task's workflow as version 1.2 did. The rule keeps reading the project's `ASANA_TOKEN` from the vault. Tasks it already imported stay linked and are not imported again. Connect an Asana account and edit or replace the rule when ready.

## Requirements

The daemon must advertise `external.capabilities.workflowOnlyRouting` and `trackerAsanaRelations` version 1, and support extension settings pages and extension secrets. A rule with no chosen workflow also needs `trackerAutoRoute` version 1; without it that rule stops before routing and the other rules still run. On an older daemon, runs stop without routing any task.

`asanaSync.status` takes no arguments and reports whether rules exist and are enabled, whether a run is active, and the last run's counts.
