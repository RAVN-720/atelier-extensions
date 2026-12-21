# Changelog

## 2.1.1

- A comment that tags you on an Asana task joins the open Atelier task that already wrote there, instead of opening a second one.

## 2.1.0

- Per rule, comments and descriptions that tag you become work, including on tasks assigned to other people. They join the Atelier task that already handles the Asana task, or its open parent task, open a linked follow-up when that task is done, and otherwise open a new task. Off by default.
- A task opened by a comment never completes the Asana task.
- OAuth apps with chosen permissions now also need `stories:read`; accounts connected before keep working and need a reconnect only to read comments.

## 2.0.0

- Settings page under Settings → Extensions.
- Each person connects their own Asana account over OAuth.
- Rules: an Asana project, assignees, statuses, an Atelier project and one or more workflows. Each workflow starts with Codex or Claude. Jev picks one when you select several.
- Rule order decides which rule owns a task. Preview before saving.
- Optional writeback per rule: completing the Atelier task completes the original Asana task.
- The version 1 configuration becomes one import-only rule and keeps its links. If it has no eligible workflow, select one to resume imports.
- Removed `asanaSync.dryRun`; use the preview in settings.

## 1.1.0

- Sync Asana blockers and parents for imported tasks.
