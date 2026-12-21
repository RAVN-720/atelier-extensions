# Slack Triage

An administrator adds Slack connections in Slack 回饋, maps selected channel IDs to Atelier projects and optionally chooses a workflow, Linear team key and assignee UUID. Requires Atelier API 1.29. Each connection pins one workspace domain, team and user, and no other connection can use the same workspace. Every channel, and mentions together with private messages, has its own destination project, which can change later. Connections may share a project. Conflicting legacy accounts stop synchronization until one connection is removed. Confirm unbound legacy routes before enabling them again. Only route channels whose contents may be shared with everyone on the destination project and team. Review access before enabling a route. Message text, file names, source links and decisions persist in the extension store. No file bodies are downloaded. Basic redaction cannot detect all confidential content.

- Grant history access for selected conversations. For live events, subscribe to message events for those conversation types, enable Socket Mode and pick an item with an app-level token with connections:write. Without it, polling and tracked-thread reads may miss old replies, edits and deletions. Sync a specific thread to reconcile it.
- Configure a personal Linear API key with issue and comment access for Linear routing. New issues default to the connected user. Leave the team blank for Atelier-only work.
- Start with review. Historical imports, edits, uncertain matches and suspected multi-issue reports need a decision. In automatic mode only new requests are eligible. Rules are one literal phrase per line. Prefix a substring with + to recognize a request, or enter an exact acknowledgement to ignore. Rules do not execute scripts.
- Review, split, create, link, skip or retry from the queue. A prior thread binding or a verified Linear attachment permits automatic matching. Similar titles are suggestions only. Check destination records before retrying a failed write. Source deletions do not undo external writes.
- Active tasks receive follow-ups. Completed work gets a linked task for new requirements. Status requests and task completion can ask an agent for a draft. Install Outbox separately for review and delivery. This package does not post to Slack or approve messages. Recheck the original conversation before sending.
- Disable a channel to stop collection. This extension's intake authorization for a project ends when no connection has an enabled channel or unfinished earlier work there.

## Connections and vault items

新增連線 opens Atelier's own picker. The first item is the person's Slack **user** token. Under 設定, a connection can also take an app-level token for live events, a Linear key, and a separate token for private messages (without one, private messages use the user token, which then needs their scopes).

- The package stores a handle to each item, never its value. It reads the value again every round, so a rotated token applies within a minute.
- A value that belongs to another Slack account stops only that connection until another item is picked. A deleted item pauses reading and says so. A Linear key of another person is refused before any write.
- Tokens saved by version 1.5 and earlier keep working: both slots become connections with the same channels, projects and history. They show as 先前儲存的權杖 until an item is picked, which deletes that saved token.
- 移除連線 ends synchronization, revokes the projects' intake access and deletes the connection's reports and settings. Tasks and vault items stay.

Build with npm run build and run npm test from the package directory.

## Changing a destination project

Pick another project for a channel, or for mentions and private messages (these two always move together), and save.

- New messages go to the new project, including those that arrived before the change and were not read yet. Reports still waiting without a task move along.
- Open work keeps its task, project, workflow and Linear team. Later replies in its thread reach that task until it is done. After that, the thread continues in the new project.
- An item is delivered to one project only. A write whose result is unknown is retried in the project where it started.
- The earlier project keeps its intake authorization until that work is done and nothing happened there for 7 days, so drafts waiting in Outbox stay valid. Atelier lets only this extension's own view end an authorization, so it ends the next time Slack 回饋 is open.
- Atelier binds a Linear issue to a task in one project. A new task for the same issue in the new project therefore names the issue without that binding.

## Unified notifications

Starting in 1.4, saving 設定所有直接標註 or enabling 一對一與群組私訊 uses the host notification router. Existing enabled legacy routes retain the previous behavior until reconfigured. Pause both legacy readers before enabling unified collection in the same connection. Choose a private project whose agent can read the same workspace account. Mentions and DMs of one connection share one project.

- **Threads.** Grant search:read and history scopes for the relevant conversation types. The reader discovers recent mentions and participation (default 30 days), explicit host watches, and subscribed threads visible in incoming Slack metadata. It polls replies and accepts Socket Mode events, including later replies without another mention. Discovery before activation only identifies thread roots. New events in the collection window take precedence over channel classification. Slack search grouping, index delays, subscription visibility, permissions and request limits can leave gaps. Bind older threads explicitly in Watch.
- **User groups.** 包含標註我所在的 Slack 群組 also takes messages that tag a user group the connected person belongs to, from the moment it is turned on. It needs usergroups:read. Membership is read every hour, and groups take turns in search, so with many groups a tag can take several minutes without Socket Mode. The agent is told the group was tagged and stays silent when someone else has taken it.
- **Private messages.** The token needs search:read and im:history. A separate item under 一對一與群組私訊 must belong to the same workspace and user. Grant im:read, mpim:read and mpim:history for supplementary history and group coverage. The reader combines search with paginated conversation discovery, history and thread reads. Each incoming message, including acknowledgments and adjacent messages, is eligible. Search remains available if optional history scopes are missing. The panel reports gaps.
- **Task delivery.** The extension keeps source identifiers, timestamps, links and task receipts for these routes. It uses the same event key across readers, and the original thread permalink to find the responsible task. A standalone DM uses its own message as the root. Self replies, edits and deletions observed in tracked threads invalidate outdated proposals. The agent checks current context before proposing a reply and any follow-up actions. These routes do not write to Linear or send Slack messages directly.
- **Review.** Install Outbox 2.3 or newer and configure delivery separately. Review existing drafts and scheduled items when pausing intake. Re-enabling starts a fresh collection window.
