# Asana Sync

Every five minutes the daemon imports open Asana tasks assigned to the configured account into the configured Atelier project. Atelier picks each new task's workflow the way it does for any new task: automatic routing among the project's active workflows. When routing picks none or fails, the task is created without a workflow, like a task a person adds without one. It copies the title, description, due date, and source link at intake. The binding uses the Asana task GID to prevent duplicate work on subsequent imports. Asana access is read-only.

Every run refreshes dependencies and parents for previously linked tasks in the configured Atelier project, including completed and reassigned tasks. Dependencies hold the local workflow until its prerequisites finish. A blocker can be tracked through Asana before it has a local task. Parent links form a native task hierarchy when both tasks have local bindings in the same project. An unimported parent remains accessible from its source link. Reading a relative never creates work for another assignee.

The importer reads the full prerequisite list before publishing changes. A verified empty list or null parent removes an imported relationship. An inaccessible task keeps its last known relationships and increments the unavailable count. Atelier accepts up to 20 distinct prerequisites per task. A larger set increments both the failed count and `overBlockerLimit`. The importer skips that task until its complete set fits, preserving previously synchronized relationships and continuing with other tasks. Manual Atelier parent assignments are preserved and conflicts are reported.

## Configure the host

Imported tasks can take any active workflow that applies to the target project, including workflows for all projects. A routed task queues its first stage through the normal Atelier scheduler. In the daemon user's private data directory, create `extension-data/atelier-asana-sync/config.json` with these values:

```json
{
  "enabled": false,
  "atelierProjectId": "<Atelier project ID>",
  "workspaceGid": "<Asana workspace GID>",
  "assigneeEmail": "owner@example.org",
  "credentialName": "ASANA_TOKEN",
  "limit": 20
}
```

Versions before 1.2.0 required a `workflowId`; it is now ignored and can stay in an existing file. The credential name refers to the project's Asana token in the host vault. A project-prefixed name ending in `_ASANA_TOKEN` is also supported. Use either a pinned `assigneeGid` or the expected email. The importer checks the token owner's identity and membership of the configured workspace before reading tasks.

Install **Asana Sync** from the extension catalog and activate the package on the daemon. The daemon must advertise `external.capabilities.trackerAsanaRelations` and `trackerAutoRoute` version 1; without them the importer stops with a configuration error before reading Asana. Call `asanaSync.dryRun` with no arguments to preview task and relationship counts without applying changes; a dry run does not route. Set `enabled` to true to start importing. Each interval re-reads the configuration and imports up to `limit` new tasks, oldest first.

A run's counts include `routed`, `unrouted` (no workflow chosen) and `routingFailed` (created without a workflow because routing failed) for the tasks it imported. `asanaSync.status` shows the switch, whether a run is active, and the outcome of the most recent scheduled run since startup. Only one run executes at a time. To pause, set `enabled` to false. A failed run retries on the next interval, retaining committed task bindings.
