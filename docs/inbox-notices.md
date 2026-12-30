# Who sends each inbox item

The five packages already handle inbound work as tasks. A routed message is not a second reason to alert the person. In core, `src/main/notification-policy.ts` selects the viewer's task questions and human handoffs. In `src/daemon/mobile-notifications.ts`, `mobileAttention` keys the item by task, and `forInbox` drops a chat copy of the same interaction and maps the task to `decision`. In `src/main/inbox/intake.ts`, `intakeInbox` updates that item and marks it handled when the question clears. Work handled entirely by an agent stays quiet.

| Event and existing surface | Inbox producer and destination |
| --- | --- |
| Slack direct or group mention, DM, routed post, reply in a participated or watched thread | `notifications.cjs` batches and calls `intake.route`. Core opens the task when it needs the person. Old reports, answered or ignored messages and the sync status stay quiet. |
| Asana assignment, description or comment tagging the account | Imports and `mentions.mjs` submit or join work, including an existing parent. Core owns task attention. The rule totals, writeback and comments already covered by an import stay quiet. |
| Notion comment or reply on a configured page | `sync.cjs` passes qualifying discussions through the comment rules to `intake.route`. Core owns task attention. Own replies invalidate pending work. Page totals stay in settings. |
| Discord help or feedback post, inline or thread reply | `discord.cjs` routes it to a task. Core owns task attention. Private messages are outside this reader. |
| Outbox's working conversations, sent receipts and live thread previews | Existing task links lead to core attention. A receipt checks the outbound message. Opening a thread is a user-initiated history read. Neither is a new inbound event. |
| Task outbox draft or calendar invite shown in Outbox | Core `src/main/outbox.ts` creates the approval interaction and opens the task. Outbox only displays it. |
| New pending extension proposal, new attested DM advancing it, or a requested rewrite returned for review | Outbox `approval` opens the exact draft after commit. Reading, editing, automatic approval, scheduling and sending do not publish it again. |
| Pending provider write in the Outbox badge and review list | Outbox `operation` opens the stored request by provider and request ID. Only the existing Outbox reads can see the review queue. The first read sets a cutoff. Already pending requests and immediate reads stay quiet. |
| A verified connection loses authorization | The package that checked it sends `reconnect` to the affected account. Slack checks user, DM and socket credentials. Discord checks bot and webhook. Asana checks OAuth and account tokens. Notion checks token and identity. Outbox checks GitHub broker sign-in. |

## Delivery boundaries

- The settings and approval views are administrative. These notices go to the seeded primary administrator (`member_admin`), never a provider user ID. Task attention follows core's viewer and assignment rules.
- No new reader or timer runs. Existing credential checks arm one durable generation per credential role. A broken connection on the first check has no prior success. Network errors, missing scopes, retries, counts and raw errors are excluded.
- A draft key hashes project, task, proposal key and revision. Service approvals use provider and request ID. Authorization loss uses connection, role and generation. Core `postInboxItem` deduplicates by member, package, kind and key within its 60-day window, including muted publications. Rate limits defer to an existing check. Outbox posts `approval` and `operation` with `awaits` and settles each once it is decided, replaced or dismissed. Outbox saves deferred draft IDs, revisions and retry times alongside service approval receipts. It rechecks the draft before retrying.
- API 1.41 resolves each kind’s `titles` in the client language, falling back to `title`. Slack, Discord, Notion and Asana open their existing `settings.page` with a connection ID. Outbox opens its workspace page. Only identifiers go in view parameters.
- SDK manifests require 1.41 because older loaders reject unknown fields. Keep the prior package release on those hosts. Managed Asana retains engine API 2. Missing notification APIs are a no-op and a rejected notice never fails the underlying action.
