# Slack Triage

An administrator connects a Slack **user** token in Slack 回饋, maps selected channel IDs to Atelier projects and optionally chooses a workflow, Linear team key and assignee UUID. The host stores connection values as encrypted extension secrets. Each of two slots pins one workspace domain, team and user. Use a separate destination project for each slot. A slot cannot reuse the other slot’s team, domain or projects. Conflicting legacy accounts stop synchronization. Confirm unbound legacy routes before enabling them again. Only route channels whose contents may be shared with everyone on the destination project and team. Review access before enabling a route. Message text, file names, source links and decisions persist in the extension store. No file bodies are downloaded. Basic redaction cannot detect all confidential content.

- Grant history access for selected conversations. For live events, subscribe to message events for those conversation types, enable Socket Mode and provide an app-level token with connections:write. Without it, polling and tracked-thread reads may miss old replies, edits and deletions. Sync a specific thread to reconcile it.
- Configure a personal Linear API key with issue and comment access for Linear routing. New issues default to the connected user. Leave the team blank for Atelier-only work.
- Start with review. Historical imports, edits, uncertain matches and suspected multi-issue reports need a decision. In automatic mode only new requests are eligible. Rules are one literal phrase per line. Prefix a substring with + to recognize a request, or enter an exact acknowledgement to ignore. Rules do not execute scripts.
- Review, split, create, link, skip or retry from the queue. A prior thread binding or a verified Linear attachment permits automatic matching. Similar titles are suggestions only. Check destination records before retrying a failed write. Source deletions do not undo external writes.
- Active tasks receive follow-ups. Completed work gets a linked task for new requirements. Status requests and task completion can ask an agent for a draft. Install Outbox separately for review and delivery. This package does not post to Slack or approve messages. Recheck the original conversation before sending.
- Disable a channel to stop collection. Disabling the last channel for a project revokes this extension's intake authorization for that project.

Build with npm run build and run npm test from the package directory.

## Direct mentions

Choose 設定所有直接標註 and select a destination project. Each new direct mention from another sender, including an acknowledgement, creates a task or follows up on a linked task in the same thread. This rule takes precedence over channel classification and stores a source link and timestamp instead of copying conversation text into the task. This rule creates no Linear writes or drafts by itself. A separate DM reader can request a draft for the same tagged DM. The project must be suitable for links to private conversations.

Use a Slack user token with search:read. Search is subject to indexing delay, user filters and grouping. For live coverage also subscribe to the user message events for accessible channel types and supply a Socket Mode app token. Repeated delivery uses the same message identity. Disabling and re-enabling starts a new collection window.

## One-to-one DM drafts

Verify the same workspace and user separately under 一對一私訊 with search:read and im:history. Choose a private project whose task agent can read that same account. Enable the route only for a suitable destination. The identity and project are pinned. Direct mentions and DMs share a pinned destination within each slot. Install Outbox 2.2 or newer for source-bound DM delivery. Configure sending separately in Outbox.

Polling starts at activation, waits for a quiet minute and keeps the latest incoming message per DM. Search indexing and filters can delay or omit messages. The reader checks history and the relevant thread, skips bots, edits, group chats, obvious acknowledgments and superseded sources, and reuses a matching direct-mention task on the same account and project. The task holds a timestamp and link. The agent reads the conversation to decide if a reply is useful, so some tasks will have no draft. Only the agent proposes a draft. Pausing stops new reads. Review existing drafts and scheduled items in Outbox separately.
