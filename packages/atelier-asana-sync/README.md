# Asana

Imports Asana tasks into Atelier by rules and, per rule, completes the original Asana task when its Atelier task is done. Everything is set up in **Settings → Extensions → Asana**.

## Connect with a vault item

Click 「選擇 Asana 個人存取權杖」 (under 「權杖與應用程式設定」 when an OAuth app is configured) and pick the vault item that holds the account's [personal access token](https://app.asana.com/0/my-apps). Requires Atelier API 1.29. The package keeps only a handle to the item and reads the token from the vault for each run, so a replaced token applies at the next one. A token of another Asana user is refused. 「改用保管庫項目」 on a connected account switches it: its rules, imported tasks and read comments stay, and a previous OAuth grant is revoked and removed.

## Connect over OAuth

Each installation uses its own Asana app. In the [Asana developer console](https://app.asana.com/0/my-apps), create an app and set:

- **Redirect URL:** `urn:ietf:wg:oauth:2.0:oob`. Asana then shows the authorization code on its own page, and you paste it into settings.
- **Permissions:** `users:read`, `workspaces:read`, `projects:read`, `tasks:read`, `stories:read`, `tasks:write`. `stories:read` reads the comments that tag you. `tasks:write` enables task completion on writeback and reviewed task changes. An app with full permissions works too; choose 「完整權限（舊應用程式）」 in settings.

Enter the app's client ID and secret in settings. The secret and every account's tokens are stored encrypted on the host and never sent to the page.

Each person connects their own Asana account. Click 「用 Asana 登入」, approve access on Asana, and paste the code back within ten minutes. Reconnecting must use the same Asana user. Disconnecting revokes the grant at Asana, or releases the vault item, and keeps the rules, which stop until the account is connected again.

## Rules

Open a connected account and use 新增規則 for each source project. Each account keeps its own rules and unsaved edits. With several accounts, use 同步優先順序 on the account list to reorder rules across accounts. 同步所有帳號 runs all enabled rules.

A rule imports the open tasks that match all of these:

- in its Asana project,
- assigned to any of its chosen assignees,
- in any of its chosen statuses (Asana sections), or in any status.

Choose at least one active workflow for the destination project. Its first stage must run on Codex or Claude. With one choice, each matching task starts that workflow directly. With several choices, Jev picks one of them for each task. Normal scheduling and dependency checks apply. If a chosen workflow becomes unavailable or Jev cannot make a valid choice, the rule stops before creating the task.

Rules are ordered. When a task matches several enabled rules, the top rule owns it for both import and writeback. If a higher rule could not read Asana this round, the task waits for it rather than going to a lower rule. 「預覽符合任務」 shows which tasks a rule would import, which are already linked and which a higher rule owns, without importing anything.

Every five minutes, and on 「立即同步」, each enabled rule imports up to its limit of new tasks, oldest first. A task is imported once: the claim is saved before routing and checked against the Atelier link afterward, so a restart, a lost response or a concurrent run never creates a second task. A rule that cannot run stops alone; the others continue.

## Comments that tag you

With 「處理 tag 我的留言」 on, a rule also brings in what other people write to the account's own user: a comment or a task description that tags them, on any Asana task in the rule's project (or workspace, for the migrated rule), whoever it is assigned to. The first enabled rule that covers the Asana task takes it.

- The Asana task already has an open Atelier task: the comment is added there and its agent is told.
- That Atelier task is done: a linked follow-up task opens.
- The Asana parent has an open Atelier task: the comment is added to it.
- Otherwise a new task opens in the rule's project and workflow. Completing it never completes the Asana task.

Comments you wrote, and comments you already answered on that task, are left out. The first round covers the last three days on open tasks; from then on finished tasks count too. Each comment is delivered once, and a round that fails reads it again. Asana offers the task search this uses only on paid plans.

## Writeback

With writeback on, completing the Atelier task marks the original Asana task complete, within seconds. Nothing else in Asana changes. Writeback happens only while the task is still in the rule's workspace and project, the rule is enabled and the rule still uses the account that imported the task. Each task is written once.

## Blockers and parents

Every run refreshes Asana blockers and parents for imported tasks, including completed and reassigned ones. Blockers hold the Atelier workflow until they finish. A parent and child imported into the same project form a task hierarchy. An unreadable task keeps its last known relations. Atelier accepts up to 20 distinct blockers per task; a task with more is skipped until its blockers fit.

## Upgrading from version 1

Your existing tasks stay linked. The old configuration becomes one import-only rule named 「指派給我的工作」 and keeps using the project's `ASANA_TOKEN` from the vault until you pick a vault item for it. If the old configuration specified an eligible workflow, that workflow stays selected. Otherwise, open the rule in Settings → Extensions → Asana, choose an eligible workflow under 「工作流程」 and click 「儲存規則」 to resume imports.

## Requirements

Update Atelier before installing Asana Sync 2.0. The daemon must support extension settings pages, extension secrets and version 1 of both `external.capabilities.workflowOnlyRouting` and `trackerAsanaRelations`.

`asanaSync.status` takes no arguments and reports whether rules exist and are enabled, whether a run is active, and the last run's counts.


## Task operations

Connect the account in Settings → Asana. From the task, call `atelier-asana-sync.agent.operations` to list operations and available accounts. Submit `atelier-asana-sync.agent.request` with the account identifier, operation, a unique key for that action and the listed parameters.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. The provider's existing grants still apply. Use `atelier-asana-sync.agent.result` with the returned id for up to 24 hours. If the outcome is uncertain, check the remote state before starting another request.
