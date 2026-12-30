# Atelier outbox

The daemon invokes `github-outbox`, `asana-outbox` and `slack-outbox` with an approved draft and a service-scoped JSON request function. Only `send` writes. Use `read` with the receipt ID to compare the remote content and `find` after an interrupted write to look up a matching result. A missing result does not establish that a write failed. Comment lookup checks the authenticated author, time, target, thread and exact body. Resource updates compare the current field.

GitHub accepts pull request URLs and review comment links ending in `#discussion_r123`. Asana accepts task links under `/0/project/task` and `/1/workspace/project/projectId/task/taskId`. Supply Asana rich text as a complete HTML body. Service-side changes to markup count as a mismatch. Attachment links are already part of the approved body. Slack posts (`slack.post`) go to a channel URL or into the thread of a message permalink, optionally at `sendAt` through Slack's own scheduler; see [CONTRACT.md](CONTRACT.md#slack-posts).

## Workspace queue (API 1.24)

Enable the package and open 訊息匣 in the workspace activity bar or the mobile extension settings. The queue is for administrators. Approval belongs to that revision only. Cancel a scheduled item before editing.

On a pending Outbox proposal, choose 交代原任務 to add an instruction of up to 4,000 characters. Only the task that wrote the draft receives it, after approval and verified delivery. Clear the reply and choose 核准並交給任務 to give the instruction without posting. Any existing actions still require their own receipts. Skipping or canceling the schedule withholds the instruction. If a handoff is uncertain, check the original task before choosing 重新交辦 in 已完成. Retrying the handoff does not resend the reply.

In an active project task chat or workflow stage, run the workspace helper:

```
node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.propose '{"key":"case-23","service":"Support","recipient":"Sample desk","target":"https://example.org/tickets/23","title":"Delivery update","context":"Last reply 12, use the project support account","body":"The replacement is ready."}'
node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.status '{"id":"<returned id>"}'
```

Agents follow [docs/agent-replies.md](docs/agent-replies.md).

Use @file.json instead of inline JSON for attachments. Supply attachments as objects with name, mimeType and dataBase64 (8 files, 3 MiB combined). Keep the same key for repeat calls. The same content returns the existing proposal, and nothing sends twice. Different content from the same task replaces a proposal that still waits for approval: its revision goes up, a click on the older version is refused, and leaving out `attachments` keeps the current files (`[]` removes them). Approved, scheduled, claimed, sent, failed and dismissed proposals keep their words. Proposals bound to a host-attested Slack, Slides, Notion or GitHub message change only through your edit or feedback in 訊息匣.

The `slack-outbox` feature also carries `proposals` (`propose`, `status`, `pending(taskId?)`). Atelier shows a task's waiting proposals to each of its runs and wakes the task once when related work finishes. Submitted drafts stay in the package data directory until managed by the operator.

Agent delivery is the default. A due item wakes the originating chat or a follow-up on the originating workflow record, even after normal task completion. The agent claims the authorized bytes once, checks for earlier replies, sends via its authorized tools and reports a verified receipt or reason. Agents need access to the destination. Missing access, changed context or ambiguous receipt requires investigation. The extension cannot intercept unrelated API calls. Chat guidance applies on activation; bind the outbox skill to workflow steps that prepare customer messages.

For direct delivery specify mode "direct" with service "GitHub" or "Asana" and a supported URL above. Supply plain text, without attachments. Connect that project's service account under [直接送出設定](#connections-api-129) before approval. Existing provider API users keep the original execution contract and approval forms.

A running coordinator checks due work every five seconds. Since 2.22.1 the queue records a claim immediately before a direct write. A restart can resume an unclaimed handoff once within the original ten-minute window. The previous callback and agent token expire before the new handoff. An interrupted agent wake can also use that single retry after 30 seconds. Claims never grant a replay. Acknowledged Slack DMs, GitHub and Asana comments retain their provider reference across restarts. Failed verification allows two further read-only checks with the original connection. Missing proof after a possible write requires manual review. Older attempts are never replayed.

A late start over ten minutes or an unverified attempt after one hour goes to 需處理. Investigate the original destination before any manual resend. Disabling the extension stops new dispatches. It cannot recall an operation already handed off.

## Inbox notices (API 1.41)

The primary workspace administrator can pause each kind separately. Outbox posts `approval` when it commits a new local proposal that waits for review, a new Slack message advances that proposal, or the agent returns a requested rewrite. Its link selects the exact draft. Refreshing an existing proposal, editing, scheduling, automatic approval and delivery checks remain silent. Live Slack and GitHub conversation history stays in the page.

When the host rate-limits a draft notice, Outbox saves its ID, revision and retry time in the same private record as service review history. The existing delivery check retries after a minute, including after a restart. It reads the draft again to verify it still needs review and drops replaced or handled revisions. The record contains no draft text, credentials or request contents.

Core owns approval forms for task drafts and calendar invites, including invites forwarded by `agent.propose`. The Outbox page only displays them. Core also owns attention for tasks handling synced messages. The badge and page already read pending service operations. The first read establishes a baseline. Later reads post `operation` for each new write awaiting review and link to that provider’s exact request. Read-only operations run immediately and stay quiet.

Since 2.34 (API 1.44) `approval` and `operation` notices stay unread until they are answered, also after being opened. Approving, scheduling or dismissing a draft, replacing it with a newer one, or losing its source settles its notice, and so does deciding a service operation or its expiry after 24 hours. Only an administrator's call may settle, so a member's dismissal is settled by the next delivery check. Older hosts mark a notice read when it is opened.

An existing GitHub connection that previously worked and now explicitly requires sign-in produces `reconnect` once per interruption. Its link opens the matching direct delivery account. Temporary failures and missing scopes do not indicate an expired sign-in.

## Connections (API 1.29)

直接送出設定 lists the accounts direct delivery uses, any number of them. Each connection is one project, one service (GitHub, Asana, or one Slack workspace for DMs) and one vault item picked in Atelier's own picker. The same item can serve several projects.

- The package stores a handle to the item, never its value, and reads the value for each delivery.
- An approval is bound to the connection, the item and a digest of its value, checked again right before the single write. A replaced value, another item or a removed connection stops a scheduled delivery under 需處理.
- Tokens saved before 2.10 keep working, scheduled approvals included. They show as 先前儲存的權杖 until an item is picked, which deletes the saved token.
- Since 2.13 (API 1.30) Slack 同步 shares the Slack item it reads DMs with (its manifest's `shareCredentialsWith`). Approving a DM with no connected account tries those items: the one whose user received the DM is connected for that project and workspace, and the send goes ahead. It shows here as 來自 Slack 同步. An account connected for another user stays; the approval is refused.
- Since 2.18 (API 1.35) an account connected in GitHub (`atelier-github-pr`) can send too. Approving a reply to a comment that package received connects the shared item whose GitHub user received it; 新增連線 also offers the shared accounts for any project. An account of another GitHub user stays, and the reply is refused with 直接送出設定. Disconnecting here does not take back what GitHub shared. A renamed or transferred repository refuses the reply, because the token follows no redirect.
- A connection made through Atelier has a token that changes every few hours. Its approval is therefore bound to the connection, the item and the numeric GitHub user instead of the token's value. Each request uses the newest token, and `GET /user` must return the approved user right before the single write.
- A refused approval shows as an error until closed. When the DM or GitHub comment has no usable account, it offers 直接送出設定.

## 訊息匣 (API 1.25)

The page lists conversation threads, not drafts. Drafts that answer the same Slack thread, GitHub pull request or review thread, Asana task, or Slides or Notion comment share one row ([threads.cjs](threads.cjs)); other targets each form their own thread. A row shows the source, place, the synced message or newest draft, the time and the number of pending drafts. The detail separates original messages from unmatched delivery receipts, Agent 補充 and drafts. Only original messages carry a sender in the conversation. 開啟原串 opens the original.

- GitHub reads the listed PR or issue with the project connection or the receiving account. PRs include general comments, published reviews with text and inline comments. A review thread shows just that discussion. Original text stays in page memory.
- Slack shows the complete thread or recent conversation in chronological order, with 載入較早的訊息 for earlier history. Your messages and the one answered are marked.
- The page reads it live from Slack when the thread opens, with the account that sends DM replies: the one connected under 直接送出設定 for the project and workspace, then the Slack items Slack 同步 shared. A DM bound to its receiving user is read only with that user's account. The procedure answers only from the page and only for a conversation it lists; the text stays in the page's memory and is never stored or passed to Atelier. It needs im:history for DMs, mpim:history for group DMs and channels:history or groups:history for channel threads; names come from the messages, users:read if granted, then Atelier's name lookup. When no account can read it, the thread says so and offers 直接送出設定.

- Slack DMs share one pending reply per task, receiving account and conversation. New messages advance its source and revision, preserving saved edits. Explicit reply threads stay separate. Delivered replies and confirmed no-action events leave 正在處理中 even while their task remains open. Exhausted retries appear under 需處理.
- 正在處理中 lists Slack messages from other people and, on hosts supporting `taskOutbox.messages({includeSynced:true})`, synced Asana mentions, GitHub discussions, Notion and Google Slides comments. The message and its drafts share one row per project and conversation. Completed work without a draft appears in 已完成 without claiming a reply was sent. Each row and task says whether the agent is replying (rewriting a draft you sent back, or answering in a task without a workflow), working on a step, waiting for you, queued or paused, and opens the task. A conversation with a draft to decide stays under 需要我處理. For active Slack conversations only, 略過 (on the row, in the detail or for selected rows; host API 1.31, `taskOutbox.skip`) stops the tasks handling the conversation and closes them as canceled without sending anything; 復原 in the notice reopens them, except a workflow task, whose cancellation stands. A later message in the conversation opens or follows up a task as usual.
- On hosts with ignore support (2.20), open the crossed-out eye on a row in 正在處理中 or choose 忽略 in its detail. Select a scope offered for this conversation and confirm. A rule applies to that source and project. It hides matching inbound work now and suppresses future sync without canceling existing tasks, modifying drafts or sending a message. Open 忽略規則 on the same tab to remove a rule and resume syncing new messages. 略過 remains the separate action that cancels an active Slack task.
- The activity bar, the Pixel shortcut and the Pixel menu show the number of conversations under 需要我處理 (`atelier-outbox.count`).
- Tabs 需要我處理, 正在處理中, 已排程 and 已完成; 傳送中, 需處理, 已失效 and 已略過 appear while they hold threads.
- 顯示 groups by 專案, 任務, 來源 or nothing and sorts by 最新活動, 送出時間 or 等最久. The choice is kept per device.
- Click the text of any pending message to edit it before approval or scheduling. Asana comments and descriptions show the text without HTML tags. Changing a link label converts it to plain text to avoid sending a misleading link. The editor escapes typed markup and keeps the original HTML unchanged when the text is unchanged. Task draft edits stay in this view until approval and apply only to the reviewed revision.
- Each draft carries its task as a pill that opens the task.
- The split send button approves at the agent's proposed time, or at once when there is none. Its arrow offers 立即送出, the proposal, presets and a custom time, all in the reader's own time zone. A proposed time that has passed is shown as passed, and the button then sends at once.
- Slack mentions and channels read as `@name` and `#channel` (Atelier 1.26 or later, with a Slack credential in the project). Typing `@name` of someone the draft already names makes a mention. The sent text keeps Slack's `<@ID>`; an id without a known name stays an id.
- Selecting several threads opens a bottom bar. Batch actions first list every draft for review.

### Task outbox drafts

Drafts that agents prepare with `node "$ATELIER_TASK_HELPER" outbox draft` live in Atelier's own task outbox and are decided through a per-task approval form. With Atelier 1.25 or later the host offers the package `workspace.taskOutbox`, so those drafts appear on the same page:

- `list()` returns pending drafts, held and Slack-scheduled approvals, and the last 30 days of finished ones.
- `decide()` resolves the same approval form the task shows: approve (optionally with edited text and a send time), dismiss, revise with feedback, reschedule or cancel a held approval, or cancel a Slack schedule. A stale revision is refused, so a form answered elsewhere cannot be decided twice.
- Atelier's dispatcher stays the only sender. The package never writes to Slack, GitHub or Asana for these drafts.

Only the package that provides `slack-outbox` receives the member, and only calls made from its own view reach it. On an older host the member is missing: the page shows this package's queue alone and `atelier-outbox.taskDecide` asks for an update. Cancelling a core schedule is final; ask the task's agent for a new draft.

## Calendar invites (API 1.31)

`agent.propose` also takes a Google Calendar invite: `{action:"calendar.invite", key, target, title, start, end, timeZone, attendees, recurrence?, location?, meet?, account?, body?, note?}`. `key` and `target` name the message it answers (in a Slack 同步 wake, the wake's exact source key and link). This package checks that source and hands the invite to Atelier's task outbox (`workspace.taskOutbox.draft`), which keeps the approval form and sends it once from the project's Google connection (`atelier-google`). A task has one waiting invite; a newer one replaces it.

In 訊息匣 the invite shares the row of the conversation it answers and shows the title, time in the event's zone, recurrence, guests, location, Meet and the agent's note. 核准並寄出邀請 approves it as written; 請 Agent 修改 sends it back. On an older Atelier the proposal is refused with a request to update.

## Slack DM delivery

Use Slack Triage 1.3 or later. With Slack 同步 sharing its item (above), approving the first DM connects the account; its token needs im:history and chat:write. Otherwise, after receiving a draft, choose 直接送出設定, its project, Slack and the exact workspace. Pick the vault item with a user token that has im:history and chat:write for the original receiving user. Use a distinct project and account per workspace. Changing the connection resets that scope’s learning. Do not submit a batch spanning multiple Slack workspaces.

Only a host-attested source key and exact DM permalink from the intake turn permit delivery. A Slack DM always uses the extension’s text-only transport, even for drafts proposed in agent mode. It checks project, approved connection and token, workspace domain, team, user, conversation, latest source and thread before the single write. It reads back the result. There is no fallback to an agent or another account. Check 需處理 before considering a manual resend. Channel replies use agent verification and separate approval rules.

## Slack DM approval rules

In 自動核准規則, an administrator can enable learning separately for a project and Slack workspace once a DM draft exists. The default is manual. Three consecutive unchanged Send confirmations on distinct eligible messages in a category enable that category for future matching drafts. A batch counts once per category. Edits, exceptions, cancellation, scheduling and failed delivery reset that category. Disabling clears its workspace rules and withdraws automatic sends that have not been claimed.

Only a host-bound Slack Triage proposal for the same key and permalink can learn or use a rule. The source must be less than an hour old, the draft must have no attachments and its text must match a fixed acknowledgment in policy.cjs. The agent supplies category (availability, received, thanks or other) and risk (low or review). Other, sensitive or uncertain replies require review. Unbound DMs cannot be delivered. Automatically approved drafts wait 60 seconds under 已排程. The drafting agent evaluates meaning and context. The delivery transport checks the latest Slack source and risk signals again before sending.

## Bound notification plans

Slack channel and Slides intake turns can propose a reply and up to twelve follow-ups together. Supply the exact host key and target, a short context summary, and actions as an array of title and body pairs. Identify the issue or task, change, and verification in each body. Use an empty reply for actions alone. Only issue tracking and same-project task notifications are supported follow-ups. Agent delivery uses existing project tools and permissions. The read-only Slides connector grants no write access.

Review, edit or remove individual operations before confirming the revision. 略過整組 dismisses the plan. 請 Agent 修改 returns feedback to the originating task with a one-use revision token. A newer event supersedes unclaimed work. Once claimed, the agent must independently recheck the latest source, account, and prior changes. Report a receipt and one entry in actionReceipts per verified operation, in approval order. Report a reason on uncertainty or partial completion. The queue validates receipt presence and count. Verification against the provider is performed by the delivery agent.

Opt in per project and source account plus channel or presentation under 自動核准規則. The existing three-approval threshold and one-minute cancellation window apply only to literal received and thanks acknowledgments without actions or attachments. Source context is required. Freshness lasts one hour from a Slack message or Slides draft. The delivery agent must still decline old, sensitive or ambiguous requests. Legacy DM notifications without a router record remain manual.

A single link-only internal handoff can learn independently. Use an empty reply and one action with `kind: "task.notify"` and `taskId` (a same-project task UUID). The host-generated text cannot be customized. The rule is scoped to the source channel or deck, project, account and receiving task. The delivery agent checks the active destination and access, forwards only the source link for read-only review, and reports the verified receipt. Any custom text, issue write, decision or combined plan needs manual approval.

## Project writing voice

- Each guide belongs to one person in one project. With Atelier API 1.42, the primary admin keeps the existing guides. Everyone else starts with an empty default guide. Older cores keep the shared project guide.
- Members use Settings → 代寫語氣 to edit only their own guides in projects they can access. The page leaves out the inbox, approvals, sending, scheduling, account connections and conversation learning.
- Open 訊息匣 → 代寫語氣 and choose a project. Edit 預設語氣 or use 新增語氣 to name a guide and describe 何時使用, such as “when reporting a delay to my manager in Slack.”
- Select a passage to comment. Each guide keeps its own draft, comments and learning result. Choose 套用 to apply the name, condition and text to your future drafts.
- Use 管理 to change priority immediately. 停用語氣 keeps the draft. Deleting a custom guide permanently removes its draft and comments.
- Confirm 從對話學習 to start a task for the selected guide. The agent uses authorized project connections and thread references to verify your messages on Slack, Asana, Notion and GitHub.
- Learning takes at least three verified samples matching the guide’s condition. The suggestion includes counts by service and considers your draft, comments, platform and recipient. Review it before replacing your draft. Ignoring it leaves the task running.
- Agents get the voice of the person the task belongs to. Unassigned tasks use the primary admin’s voice. A person with no applied guide gets empty instructions.
- Read the voice with `node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.propose '{"voiceOnly":true}'`. This leaves proposals, approvals, scheduling and delivery unchanged.
- When the result lists guides, repeat the lookup with `guideId` set to the first clear match for the conversation, service and recipient, or `default` if none match. Use only that guide.

## Service requests (API 1.39)

Pending API requests from Slack, Asana, GitHub, Linear, Notion, Google Calendar and Google Slides appear in the pending list. Each decision identifies one provider and one stored request. Requests are excluded from batch actions, scheduling and automatic sending. The provider checks the original account and task before execution and returns the result to that task.

## Discord (2.24)

In 訊息匣 → 直接送出設定, connect **Discord Webhook** for announcements and **Discord Bot** for replies separately. Select the project, then a Vault item shared by the Discord integration or a credential in Vault. The first holds an incoming webhook URL; the second holds a bot token without its authorization prefix. The bot needs access to read the original message and send in the selected channel or thread. Each project can connect one of each. A grant scoped to a different project is refused.

Use `atelier-outbox.agent.propose` with `service: "Discord"`, `mode: "direct"` and up to 2,000 characters of text. Use a public channel link (`https://discord.com/channels/<guild>/<channel>`) for announcements. Use the original message link with its final message ID for bot replies. For an intake wake copy its exact `discord:<guild>:<channel>:<message>` key and target. Never put credentials in a draft. Replies do not ping the original author; all sends disable mention parsing and link previews.

Approval and scheduling use the existing queue. The sender checks the guild and channel, claims one write, records a message permalink and reads back the text and sender. A missing receipt after an interrupted write requires review in the channel. Due items need a running coordinator. Keep the independent outage monitor outside this queue.
