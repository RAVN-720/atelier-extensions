# Discord

Use Settings → Discord → Add announcement webhook. Select a project-scoped Discord incoming webhook in the Atelier vault. The connection verifies the server, webhook and channel directly with Discord. Each server belongs to one project in this workspace. The extension shares the selected grants with Atelier Outbox.

1. Open the connection and optionally select a bot token from the same project's vault. Invite the bot to this server with View Channel, Read Message History, Send Messages and Send Messages in Threads restricted to the support channels. Enable Message Content Intent on the Discord application.
2. Choose distinct help and feedback text channels and save. Incoming messages start at activation time. New posts, inline replies and active public threads are checked every 30 seconds. No private threads, DMs, historical imports or attachment downloads. Polling may miss posts deleted or threads archived before the next successful poll.
3. In Outbox direct delivery settings, connect Discord Webhook for announcements and Discord Bot for replies, using the same project and items. Outbox handles review, editing, scheduling and receipts. Disconnect the corresponding Outbox accounts there if retiring a connection. Disconnecting here stops intake and retains tasks and vault entries.
4. In a project task, use the Discord announcements skill. A task can discover verified channels with `node "$ATELIER_TASK_HELPER" extension atelier-discord.agent.announcements '{}'`. Propose a draft to `atelier-outbox.agent.propose` with mode `direct`, service `Discord`, the returned channel URL as target, a unique event/phase key, recipient, title, context and body. Choose the delivery time during review. During intake a reply must use the original message URL and event key.

Requires an Atelier coordinator supporting Discord notification scopes and an Outbox build with Discord direct delivery. A disconnected coordinator cannot run an extension. Use an independent health monitor with a dedicated webhook for outage and recovery notifications.

## Recovery and data handling

The workspace's encrypted extension store keeps grant handles, channel routing, per-channel snowflake cursors and the latest 4,096 reply references per server. Bot and webhook values stay in the vault and are read on demand. The bot identity is checked every poll. A replacement bot requires disconnecting the old one first. A moved webhook must be explicitly reconnected. The intake event key and message permalink make replay idempotent across restarts. Source text is untrusted and only passes through the authorized project task and Outbox. Provider errors never expose request URLs or tokens.
