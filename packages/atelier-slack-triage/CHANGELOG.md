# Changelog

## 1.14.1

- Open the affected Slack account from a reconnect notice after a verified token expires or loses access. Mentions, private messages and thread replies continue to go to tasks.

## 1.13.5

- Outbox can skip future messages from a sender, a channel, or a sender in a channel. Each rule applies within one project and Slack workspace.

## 1.13.0

- Dispatch up to four conversations at once after a shorter batching window. Reuse the original DM task and recognize replies sent by the owner through an app.

## 1.9.0

- Shows its own icon (the Slack glyph Outbox uses, from Lucide, ISC) in 設定 and the extension list. Requires Atelier API 1.32.

## 1.8.0

- 設定 → Slack 同步 lists the connected workspaces, each with its state, the project for mentions and private messages, the last sync and any error. A row opens that workspace's page with its tokens, 標註我, 私訊, channels and 移除連線; 新增連線 opens the new one. Escape or the back control returns to the list.
- When a private message settles a meeting (a time agreed or accepted, once or repeating), the agent also proposes a Google Calendar invite to that person, even when no reply is needed. It waits in 訊息匣 next to the reply; you approve it and Atelier sends it from your Google account. Needs Atelier API 1.31, 訊息匣 2.14 and a connection under 設定 → Google (Google 1.0) for the project.
- A private conversation (one-to-one or group DM, with the replies in its threads) is one unit of work, and so is a channel thread. Up to 1.7 every top-level private message opened its own task and woke its own agent.
- New messages of one conversation or thread go together: they wait until two minutes pass without another one (at most ten minutes after the first), then reach Atelier as one event that names the conversation, the people, how many messages and from when to when, with links to the first and the latest. The agent reads them in Slack and drafts at most one reply, to the latest message. Message text still never enters Atelier.
- The batch follows up the conversation's newest open task, including tasks 1.7 opened for single messages; otherwise it opens one. Messages 1.6 and 1.7 already delivered are not delivered again.
- Your own message in a conversation answers what waits there before it: those messages go nowhere, and drafts already waiting for that conversation are outdated.
- Group DMs whose ids start with C, as Slack gives them now, are read as private messages. Up to 1.7 they were dropped, and their history reader failed.
- A private conversation that cannot be read any more (`channel_not_found`, `not_in_channel`) is skipped and listed in the sync status by id, instead of reporting missing scopes. Only a missing scope names the scopes to add.

## 1.7.0

- Renamed to 「Slack 同步」. Setup moved to 設定 → Slack 同步; the 「Slack 回饋」 page and the Slack section on tasks are removed.
- A message in a routed channel opens or follows up a task in that channel's project, the same way mentions and private messages do. The review queue, phrase rules, automatic mode and completion drafts are removed.
- Linear 建單已移到 Linear tools（`atelier-linear-tools` 1.5）. The Linear key, team key and assignee of a connection are not migrated; set them up again under 設定 → Linear 建單. The vault item picked for the Linear key is released with the connection's next change.
- Channels that waited for review, and mentions or private messages still on the intake of version 1.3 and earlier, pause until 重新啟用.
- Private messages that still wait for your answer are delivered when collection starts (enable, 重新啟用 or this upgrade), looking back 7 days. Up to 1.6, only private messages that arrived after enabling were processed.
- The Slack item picked for a connection is also given to 訊息匣 (Outbox 2.13), which replies to private messages with it; no second setup. Requires Atelier API 1.30. Items picked before 1.7 are shared the next time they are picked.
- Connections, projects, private-message settings and delivery history of 1.6 carry over.
