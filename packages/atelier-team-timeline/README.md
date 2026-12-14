# Team Timeline

Read-only Asana work grouped by assignee in Projects. Only the admin view can read tasks. The view polls every five minutes while visible. A task in multiple sprints counts once in the latest sprint. Cost and estimate are separate numeric fields, not a utilization percentage. Unassigned tasks and items outside the calendar remain searchable.

Create a private `extension-data/atelier-team-timeline/config.json` under the coordinator data directory. Reference a project vault entry by name. Never store a token in this file.

```json
{
  "atelierProjectId": "11111111-1111-4111-a111-111111111111",
  "credentialName": "ASANA_TOKEN",
  "workspace": "100",
  "teamId": "200",
  "anchor": {"number": 7, "year": 2026, "monthDay": "1201"},
  "projects": [{"gid":"300","team":"Design"},{"gid":"400","team":"Web","lookupOnly":true}]
}
```

Use an anchor at least one sprint before today. Active projects named like `Sprint 7 1201-1220` are ordered by number, starting in the anchor year. Include the previous, current and next two sprints when present. For other naming schemes supply an explicit `sprints` array of objects with gid, name, start and end (ISO dates). Optional projects add open backlog tasks unless lookupOnly is set. Team labels use the first matching project, then the parent’s memberships. Optional people is a list of assignee IDs. Only individually scheduled subtasks appear. Unrecorded work and missing estimates cannot be inferred.

## Monthly metrics

Place a private metrics.json beside config.json. The file contains title, pointsProjectId (a product backlog project ID) and metrics. Each metric has a lowercase id, name, unit, numeric target, note and optional integer or quarter flags. The reserved points and billing series read completed Asana Cost and AWS Cost Explorer USD UnblendedCost respectively. Use the existing project vault for AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. The billing reference is configured in USD. A quarterly points goal is divided by three for its monthly guide. A quarterly count uses a running total within each quarter. Missing months break the line.

Manual observations are kept in monthly-values.json in this extension's private data directory. The editor validates previous values before replacing a month field. It does not change external services. A missing observation is distinct from zero.
