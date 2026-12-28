# Slack

Slack messages become work in Atelier: a message that mentions you, a private message, or any message people post in a channel you route opens a task in its project, or follows up the task that already has its thread. Replies are proposed through 訊息匣 (atelier-outbox) and sent only after approval. Requires Atelier API 1.30 and an administrator. The package id stays `atelier-slack-triage`, so earlier installs update in place.

Setup: 設定 → Slack → 選擇 Slack 使用者權杖, pick the vault item with the person's Slack **user** token, then enable 標註我, 私訊 and any channels.

- **Connections.** Each connection is one Slack workspace and user, with its own vault items and projects. Several users can connect the same workspace. Each user connects once per workspace. When the workspace is shared, socket events need a matching user authorization. Polling still uses the individual user token. The package keeps a handle to each item, never its value, and reads the value every round, so a rotated token applies within a minute. A value of another Slack account stops only that connection until another item is picked; a deleted item pauses reading and says so.
- **Tokens.** The user token needs search:read and history scopes for the conversation types it reads. 即時接收權杖 is an optional app-level token with connections:write for Socket Mode; without it, Slack is polled every minute. Private-message search runs every 15 seconds, subject to Slack limits. 私訊專用權杖 is optional and must belong to the same workspace and user; without it, private messages use the user token, which then needs im:history (and im:read, mpim:read, mpim:history for full coverage).
- **標註我.** Messages that name you, and replies in threads you took part in (looked up as far back as the number of days set), go to one project. 包含標註我所在的 Slack 群組 also takes tags of user groups you belong to (needs usergroups:read).
- **私訊.** Choose the destination for one-to-one and group private messages separately from 標註我. Existing destinations stay in effect until edited. Group DMs are recognized by Slack's group-DM flag, whatever their id. A conversation that cannot be read any more (closed, left, or from another organization) is skipped and listed by id in the sync status.
- **Unanswered private messages.** When private-message collection starts (first enable, 重新啟用, or the upgrade of a route that was already on), it also looks back 7 days: in every conversation and thread where someone else wrote after your own latest message, those messages are delivered. Conversations you answered, bot messages and anything older stay out. Each discussion’s unanswered messages go as one batch, and each message is delivered once, however it was found. Mentions and channels take only what arrives after enabling.
- **頻道.** Each routed channel has its own project and workflow. Select a public or private channel or paste its ID. Removing a channel stops collection and leaves existing tasks in place. Every message people post there, including replies, opens or follows up a task; bots and your own messages do not. Your own reply outdates drafts waiting for that thread. Only route channels whose contents may be shared with everyone on the destination project.
- **One conversation, one task.** A private conversation (one-to-one or group DM, including the replies in its threads) is one unit of work; in a channel, a thread is. Top-level messages and replies in each explicit thread are batched separately. After ten seconds without another message (up to thirty seconds from the first), each batch goes as one event, keyed and linked by its latest message. For example, "Slack DM … has 12 new messages from … from … to …". The agent reads them in Slack and updates one pending reply for that discussion, keeping the wording when it still fits. Each route can hand off four conversations at once.
- **Which task.** The conversation's newest open task gets the batch as a follow-up; for a channel thread, the host finds the task that has the thread, then a task bound to it with a watch. Otherwise a task opens. The task gets only source identifiers, times, counts and links; the agent reads the messages in Slack with the project's own credential.
- **Your own answer.** A top-level answer covers earlier top-level messages. A reply inside a thread covers that thread and its root. Earlier messages it covers leave the queue, and their waiting drafts in 訊息匣 expire.
- **Changing a project.** New messages, including ones not read yet, go to the new project. Open work keeps its task and project; later replies in its thread reach that task until it is done, then continue in the new project. The earlier project keeps its intake access until that work is done and nothing happened there for 7 days, so drafts waiting in 訊息匣 stay valid. Atelier lets only this package's own page end an access grant, so it ends the next time 設定 → Slack is open.
- **移除連線** ends synchronization, revokes the projects' access and deletes the connection's records and settings. It cannot be undone. Tasks and vault items stay.

Gaps: Slack search indexing, permissions and request limits can delay or miss a mention; the page shows these. This version stores no message text; reports kept by earlier versions stay until the connection is removed.

## Upgrading from 1.7

- Messages 1.7 delivered one by one are not delivered again. New messages of a conversation follow up the newest task 1.7 opened for it that is still open; the tasks it opened per message stay as they are.
- Nothing to set up again.

## Upgrading from 1.6 and earlier

- Connections, vault items, tokens saved by 1.5 and earlier, channel and mention projects, private-message settings and the records of what was already delivered carry over. Nothing is delivered twice.
- Linear 建單已移到 Linear tools（`atelier-linear-tools`）. The Linear key, team key, assignee and the 回報 queue (review, split, create, link, skip, automatic mode and phrase rules) are gone from this package and are not migrated. Set up Linear again under 設定 → Linear; open queue items are not carried over.
- A channel that waited for review (人工確認), and mentions or private messages still on the intake of version 1.3 and earlier, show 待重新啟用 and receive nothing until you press 重新啟用, because from now on every message opens or follows up a task.
- Tasks that earlier versions opened from a channel keep getting the replies of their thread.
- An enabled 私訊 route looks back once after the upgrade, so private messages from the 7 days before it that you have not answered are delivered too.
- The 回報 page and the Slack section on tasks are gone: the tasks themselves and 訊息匣 show the conversations.

Build with `npm run build` and run `npm test` from the package directory.


## Task operations

Connect the account in Settings → Slack. From the task, call `atelier-slack-triage.agent.operations` to list operations and available accounts. Submit `atelier-slack-triage.agent.request` with the account identifier, operation, a unique key for that action and the listed parameters.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. The provider's existing grants still apply. Use `atelier-slack-triage.agent.result` with the returned id for up to 24 hours. If the outcome is uncertain, check the remote state before starting another request.

Inbox ignore rules apply before delivery to a task. The queue keeps only a category label for a recognized short message. A muted event advances the read position without sending a reply.
