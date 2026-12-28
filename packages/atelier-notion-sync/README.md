# Notion

Comments on Notion pages you created become work in Atelier. Requires Atelier API 1.41 and an administrator.

- **Sign in again.** A previously working connection that loses its authorization opens directly from the inbox. Comments still go through their tasks.
- **Whose pages.** Every page the token's person created, including pages an agent created with the same token. Pages by other people are not read, so a mention there does not arrive.
- **Which task.** The task already handling the discussion, then an open task working on the page or on a page above it. Otherwise one new task for the whole group of pages; comments on its other pages join it. "Above" stops at the last page the person created.
- **Which comments.** Every unresolved comment by other people that the person has not answered, however old. Each arrives once; comments written during a pause arrive after it. An own reply invalidates older drafts.
- **Inbox ignores.** On supported hosts, the sync checks each incoming message against the project’s ignored threads and categories. It classifies text in memory and passes only the category with the usual source metadata. Ignored messages count as read. Removing a rule affects future messages.
- **Timing.** Notion does not mark a page as edited when someone comments, so each round reads the pages again: ordinary pages every 15 minutes, database rows 200 at a time. A round stays under 120 requests a minute.
- **Replies.** The task proposes a reply through 訊息匣 and posts only after approval, with the project's own Notion credential.

**Accounts and rules.** Connect each account once. Choose Add sync rule to map a page you created to a project and workflow. Paste a Notion page URL or ID. Add another rule for each separate page. One optional account-wide rule covers all other pages you created. A page rule takes priority, even when paused. Removing it returns the page to the account-wide rule. Already delivered comments keep their original destination. The previous single destination becomes a rule with its existing progress.

Open 設定 → Notion, press 選擇 Notion 權杖, and pick a personal Notion token that can read pages and comments. Open the account and choose 新增同步規則. The package keeps only a handle to the item and reads the value from the vault each round, so a replaced token applies at once.


## Task operations

Connect the account in Settings → Notion. From the task, call `atelier-notion-sync.agent.operations` to list operations and available accounts. Submit `atelier-notion-sync.agent.request` with the account identifier, operation, a unique key for that action and the listed parameters.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. The provider's existing grants still apply. Use `atelier-notion-sync.agent.result` with the returned id for up to 24 hours. If the outcome is uncertain, check the remote state before starting another request.
