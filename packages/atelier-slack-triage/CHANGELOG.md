# Changelog

## 1.9.0

- 設定 → Slack 同步 lists the connected workspaces, each with its state, the project for mentions and private messages, the last sync and any error. A row opens that workspace's page with its tokens, 標註我, 私訊, channels and 移除連線; 新增連線 opens the new one. Escape or the back control returns to the list.

## 1.8.0

- When a private message settles a meeting (a time agreed or accepted, once or repeating), the agent also proposes a Google Calendar invite to that person, even when no reply is needed. It waits in 訊息匣 next to the reply; you approve it and Atelier sends it from your Google account. Needs Atelier API 1.31, 訊息匣 2.14 and a connection under 設定 → Google (Google 1.0) for the project.

## 1.7.0

- Renamed to 「Slack 同步」. Setup moved to 設定 → Slack 同步; the 「Slack 回饋」 page and the Slack section on tasks are removed.
- A message in a routed channel opens or follows up a task in that channel's project, the same way mentions and private messages do. The review queue, phrase rules, automatic mode and completion drafts are removed.
- Linear 建單已移到 Linear tools（`atelier-linear-tools` 1.5）. The Linear key, team key and assignee of a connection are not migrated; set them up again under 設定 → Linear 建單. The vault item picked for the Linear key is released with the connection's next change.
- Channels that waited for review, and mentions or private messages still on the intake of version 1.3 and earlier, pause until 重新啟用.
- Private messages that still wait for your answer are delivered when collection starts (enable, 重新啟用 or this upgrade), looking back 7 days. Up to 1.6, only private messages that arrived after enabling were processed.
- The Slack item picked for a connection is also given to 訊息匣 (Outbox 2.13), which replies to private messages with it; no second setup. Requires Atelier API 1.30. Items picked before 1.7 are shared the next time they are picked.
- Connections, projects, private-message settings and delivery history of 1.6 carry over.
