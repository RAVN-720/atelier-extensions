# Changelog

## 2.0.0

- Settings page under Settings → Extensions.
- Each person connects their own Asana account over OAuth.
- Rules: an Asana project, assignees, statuses, an Atelier project and one or more workflows. Jev picks among several workflows; with none chosen, Atelier routes each task as 1.2.0 did.
- Rule order decides which rule owns a task. Preview before saving.
- Optional writeback per rule: completing the Atelier task completes the original Asana task.
- The version 1 configuration becomes one import-only rule with automatic routing; its links are kept.
- Removed `asanaSync.dryRun`; use the preview in settings.

## 1.1.0

- Sync Asana blockers and parents for imported tasks.
