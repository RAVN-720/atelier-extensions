# Google Slides

Connect your account in 設定 → Google 簡報. Enter a title and choose 新增簡報 to create a deck. Open the link to edit it in Google Slides. Comment sync is optional. Requires Atelier API 1.36.

## Task requests

Use `atelier-slides-sync.agent.operations` for connected accounts and [Google Slides v1 methods](https://developers.google.com/workspace/slides/api/reference/rest). Specify `account` if multiple accounts are listed. Request a new deck or use its ID to read, edit, inspect a single page or retrieve a thumbnail.

```sh
node "$ATELIER_TASK_HELPER" extension atelier-slides-sync.agent.request '{"key":"deck","operation":"presentations.create","body":{"title":"Product plan"}}'
node "$ATELIER_TASK_HELPER" extension atelier-slides-sync.agent.request '{"key":"first-page","operation":"presentations.batchUpdate","path":{"presentationId":"DECK_ID"},"body":{"requests":[{"createSlide":{"slideLayoutReference":{"predefinedLayout":"TITLE"}}}]}}'
```

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. Check `atelier-slides-sync.agent.result` with the returned `id`. Use the new `presentationId` in place of `DECK_ID` for the second request. Keep the same key on retry and check Google before repeating an uncertain write. Limit large reads with `query.fields`.

## Accounts and comment sync

**Accounts and rules.** Connect each account once. Choose Add sync rule for each presentation or project you want to follow. A presentation link or ID selects only that deck. A project rule follows presentations watched by that project and can include additional comments. A specific presentation rule takes priority on that account, even when paused. Removing it lets matching project rules receive future comments. Existing connections keep their read positions and scope as their first rule.

**Setup.** Open 設定 → Google 簡報 and press 連接 Google 帳號. Choose where Atelier keeps the account (全域 or one project), press 連接 Google, sign in on Google's page and press 允許. To sync comments, open the account, press 新增同步規則, choose the source and project, and press 啟用同步. An administrator enables the Google Drive and Slides APIs and sets up Google once in 設定 → 憑證 → 連線應用程式.

**Connection through Atelier.** Approve `https://www.googleapis.com/auth/presentations` to create and edit presentations. Existing `https://www.googleapis.com/auth/drive.readonly` grants continue to support comment sync until you reconnect to enable editing. Atelier keeps the Google grant and hands the package short-lived access tokens; a refused token is replaced once with a fresh one. Connecting the same account again refreshes its connection. A lapsed grant or a missing permission shows 需要重新連接; 重新連接 opens Google's page for the same account. 移除連線 hands the account back to Atelier, which revokes it at Google once no other extension uses it.

**Authorized-user JSON.** Connections that read a vault item keep working. The item holds the authorized-user JSON Google's own tools write, `{"client_id","client_secret","refresh_token"}`; other keys are ignored, and the grant needs `https://www.googleapis.com/auth/drive.readonly`. The package keeps only a handle to the item and reads the value from the vault each round, so a replaced value applies at once; a value of another Google account is refused. The Google 授權 JSON row on the settings page adds such a connection; an open connection replaces its item there. Pressing 重新連接 on one moves it onto an Atelier connection of the same account: it keeps its project, scope and read positions, and its vault item is released.

**Scope.** Each project rule reads the decks and threads its project watches. Two options add all owned presentations and personally relevant threads on accessible presentations: mentions and assignments to the primary email and discussions the person takes part in. Either option routes matching links from across the account to the chosen project, so use an account appropriate for it. Enabling or resuming starts a new window and excludes earlier comments; an option added while enabled starts at that moment for the files it adds. When two connections share a project, each comment arrives once.

**Rounds.** The background job checks every five minutes. It reads paginated comments directly, including replies and actions to resolve or reopen a thread. File modification time is not a reliable signal for comments. Broad discovery scans every matching Drive file and can take longer than one interval. Only files returned by the Drive user corpus or explicitly watched by URL are reachable. Aliases, edits to existing comments and deletions are not new events. Failure leaves a file's checkpoint unchanged. Retries overlap by five minutes and skip what was delivered. The host selects the responsible task. Own replies invalidate older proposals.

**Inbox ignores.** On supported hosts, the sync checks each incoming message against the project’s ignored threads and categories. It classifies text in memory and passes only the category with the usual source metadata. Ignored messages count as read. Removing a rule affects future messages.

**Upgrading from 1.0.** The connection keeps its project, scope and read positions, and keeps using the credentials entered before. Picking a vault item for it deletes them from the extension's secret store.

The task stores a link and source identifiers. The task agent needs independent project-authorized access to read the discussion in context. Install Outbox for approval and delivery. A missing grant, ambiguous identity or a superseding reply must stop delivery.
