# Asana Sync

Every five minutes the daemon imports open Asana tasks assigned to the configured account into a project-specific workflow with a single Codex or Claude step. It copies the title, description, due date, and source and dependency links at intake. The binding uses the Asana task GID to prevent duplicate work on subsequent imports. Asana access is read-only.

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

Install **Asana Sync** from the extension catalog and activate the package on the daemon. Call `asanaSync.dryRun` with no arguments to count eligible and already linked tasks. Set `enabled` to true to start importing. Each interval re-reads the configuration and imports up to `limit` new tasks, oldest first.

`asanaSync.status` shows the switch, whether a run is active, and the outcome of the most recent scheduled run since startup. Only one run executes at a time. To pause, set `enabled` to false. A failed run retries on the next interval, retaining committed task bindings.
