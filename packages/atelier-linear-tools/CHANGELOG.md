# Changelog

## 1.6.0

- 設定 → Linear 建單 lists the connections, each with its state, project and team key. A row opens that connection's page with its vault item, project, team key, assignee and 移除連線; 新增連線 opens the new one. Escape or the back control returns to the list.

## 1.5.0

- New settings page 設定 → Linear 建單: connections pick a Linear API key from the vault, one Atelier project each, a team key and an optional assignee.
- New Linear section on tasks of connected projects: create an issue, link an existing one (with title search) or skip.
- Takes over the Linear issue writing that Slack 同步 (atelier-slack-triage) did up to 1.6. Its settings and open review queue are not migrated.
- The local commands are unchanged.
