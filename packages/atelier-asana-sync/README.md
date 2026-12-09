# Asana Sync

Every five minutes the daemon imports open Asana tasks assigned to the configured account into a project-specific workflow with a single Codex or Claude step. It copies the title, description, due date, and source link at intake. The binding uses the Asana task GID to prevent duplicate work on subsequent imports. Asana access is read-only.

Every run refreshes dependencies and parents for previously linked tasks in the configured Atelier project, including completed and reassigned tasks. Dependencies hold the local workflow until its prerequisites finish. A blocker can be tracked through Asana before it has a local task. Parent links form a native task hierarchy when both tasks have local bindings in the same project. An unimported parent remains accessible from its source link. Reading a relative never creates work for another assignee.

The importer reads the full prerequisite list before publishing changes. A verified empty list or null parent removes an imported relationship. An inaccessible task keeps its last known relationships and increments the unavailable count. Atelier accepts up to 20 distinct prerequisites per task. A larger set increments both the failed count and `overBlockerLimit`. The importer skips that task until its complete set fits, preserving previously synchronized relationships and continuing with other tasks. Manual Atelier parent assignments are preserved and conflicts are reported.

## Configure the host

Create an active workflow scoped to the target project. Connect start to one Codex or Claude stage, then connect that stage to end. Use unconditional edges. Set the stage goal to start the work described in the Asana task and ask the user only when a required decision or missing information prevents progress. Task creation queues the stage through the normal Atelier scheduler. In the daemon user's private data directory, create `extension-data/atelier-asana-sync/config.json` with these values:

```json
{
  "enabled": false,
  "atelierProjectId": "<Atelier project ID>",
  "workflowId": "<single-agent workflow ID>",
  "workspaceGid": "<Asana workspace GID>",
  "assigneeEmail": "owner@example.org",
  "credentialName": "ASANA_TOKEN",
  "limit": 20
}
```

The credential name refers to the project's Asana token in the host vault. A project-prefixed name ending in `_ASANA_TOKEN` is also supported. Use either a pinned `assigneeGid` or the expected email. The importer checks the token owner's identity and membership of the configured workspace before reading tasks.

Install **Asana Sync** from the extension catalog and activate the package on the daemon. The daemon must advertise `external.capabilities.trackerAsanaRelations` version 1. Call `asanaSync.dryRun` with no arguments to preview task and relationship counts without applying changes. Set `enabled` to true to start importing. Each interval re-reads the configuration and imports up to `limit` new tasks, oldest first.

`asanaSync.status` shows the switch, whether a run is active, and the outcome of the most recent scheduled run since startup. Only one run executes at a time. To pause, set `enabled` to false. A failed run retries on the next interval, retaining committed task bindings.
