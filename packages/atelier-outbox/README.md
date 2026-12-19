# Atelier outbox

The daemon invokes `github-outbox`, `asana-outbox` and `slack-outbox` with an approved draft and a service-scoped JSON request function. Only `send` writes. Use `read` with the receipt ID to compare the remote content and `find` after an interrupted write to look up a matching result. A missing result does not establish that a write failed. Comment lookup checks the authenticated author, time, target, thread and exact body. Resource updates compare the current field.

GitHub accepts pull request URLs and review comment links ending in `#discussion_r123`. Asana accepts task links under `/0/project/task` and `/1/workspace/project/projectId/task/taskId`. Supply Asana rich text as a complete HTML body. Service-side changes to markup count as a mismatch. Attachment links are already part of the approved body. Slack posts (`slack.post`) go to a channel URL or into the thread of a message permalink, optionally at `sendAt` through Slack's own scheduler; see [CONTRACT.md](CONTRACT.md#slack-posts).

## Workspace queue (API 1.24)

Enable the package and open 需要我處理 in the workspace or mobile extension settings. The queue is for administrators. Review the target, plain text and attachments, group by task or project, and approve the selected revisions for immediate delivery or a time in the workspace time zone. Cancel a scheduled item before editing. Approval belongs to that revision only.

In an active project task chat or workflow stage, run the workspace helper:

```
node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.propose '{"key":"case-23","service":"Support","recipient":"Sample desk","target":"https://example.org/tickets/23","title":"Delivery update","context":"Last reply 12, use the project support account","body":"The replacement is ready."}'
node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.status '{"id":"<returned id>"}'
```

Use @file.json instead of inline JSON for attachments. Supply attachments as objects with name, mimeType and dataBase64 (8 files, 3 MiB combined). Keep the same key for repeat calls. Existing proposals, including completed ones, do not send twice. Submitted drafts stay in the package data directory until managed by the operator.

Agent delivery is the default. A due item wakes the originating chat or a follow-up on the originating workflow record, even after normal task completion. The agent claims the authorized bytes once, checks for earlier replies, sends via its authorized tools and reports a verified receipt or reason. Agents need access to the destination. Missing access, changed context or ambiguous receipt requires investigation. The extension cannot intercept unrelated API calls. Chat guidance applies on activation; bind the outbox skill to workflow steps that prepare customer messages.

For direct delivery specify mode "direct" with service "GitHub" or "Asana" and a supported URL above. Supply plain text, without attachments. In the queue's connection settings, connect that project's service account before approval. Replacing its credentials invalidates a scheduled delivery. Credentials use extension-scoped encrypted storage. Existing provider API users keep the original execution contract and approval forms.

A running coordinator checks due work every five seconds. A late start over ten minutes or an unverified attempt after one hour goes to 需處理. Investigate the original destination before any manual resend. Disabling the extension stops new dispatches. It cannot recall an operation already handed off.

## Slack DM delivery

Use Slack Triage 1.3 or later. After receiving a draft, choose 直接送出設定, its project, Slack and the exact workspace. Supply a user token with im:history and chat:write for the original receiving user. Use a distinct project and account per workspace. Connections are encrypted separately. Changing the connection resets that scope’s learning. Do not submit a batch spanning multiple Slack workspaces.

Only a host-attested source key and exact DM permalink from the intake turn permit delivery. A Slack DM always uses the extension’s text-only transport, even for drafts proposed in agent mode. It checks project, credential generation, workspace domain, team, user, conversation, latest source and thread before the single write. It reads back the result. There is no fallback to an agent or another account. Check 需處理 before considering a manual resend. Channel replies use agent verification and separate approval rules.

## Slack DM approval rules

In 自動核准規則, an administrator can enable learning separately for a project and Slack workspace once a DM draft exists. The default is manual. Three consecutive unchanged Send confirmations on distinct eligible messages in a category enable that category for future matching drafts. A batch counts once per category. Edits, exceptions, cancellation, scheduling and failed delivery reset that category. Disabling clears its workspace rules and withdraws automatic sends that have not been claimed.

Only a host-bound Slack Triage proposal for the same key and permalink can learn or use a rule. The source must be less than an hour old, the draft must have no attachments and its text must match a fixed acknowledgment in policy.cjs. The agent supplies category (availability, received, thanks or other) and risk (low or review). Other, sensitive or uncertain replies require review. Unbound DMs cannot be delivered. Automatically approved drafts wait 60 seconds under 已排程. The drafting agent evaluates meaning and context. The delivery transport checks the latest Slack source and risk signals again before sending.

## Bound notification plans

Slack channel and Slides intake turns can propose a reply and up to twelve follow-ups together. Supply the exact host key and target, a short context summary, and actions as an array of title and body pairs. Identify the issue or task, change, and verification in each body. Use an empty reply for actions alone. Only issue tracking and same-project task notifications are supported follow-ups. Agent delivery uses existing project tools and permissions. The read-only Slides connector grants no write access.

Review, edit or remove individual operations before confirming the revision. 略過整組 dismisses the plan. 請 Agent 修改 returns feedback to the originating task with a one-use revision token. A newer event supersedes unclaimed work. Once claimed, the agent must independently recheck the latest source, account, and prior changes. Report a receipt and one entry in actionReceipts per verified operation, in approval order. Report a reason on uncertainty or partial completion. The queue validates receipt presence and count. Verification against the provider is performed by the delivery agent.

Opt in per project and source account plus channel or presentation under 自動核准規則. The existing three-approval threshold and one-minute cancellation window apply only to literal received and thanks acknowledgments without actions or attachments. Source context is required. Freshness lasts one hour from a Slack message or Slides draft. The delivery agent must still decline old, sensitive or ambiguous requests. Legacy DM notifications without a router record remain manual.

A single link-only internal handoff can learn independently. Use an empty reply and one action with `kind: "task.notify"` and `taskId` (a same-project task UUID). The host-generated text cannot be customized. The rule is scoped to the source channel or deck, project, account and receiving task. The delivery agent checks the active destination and access, forwards only the source link for read-only review, and reports the verified receipt. Any custom text, issue write, decision or combined plan needs manual approval.
