# Changelog

## 2.7.1

- A working account that loses authorization gets one inbox notice with a link to reconnect it (Atelier API 1.41). Comments that tag you still go through their tasks.

## 2.6.9

- Check Asana every 15 minutes, counted from the last stored round, so a host restart neither repeats a round nor postpones the next one.

## 2.6.8

- Skip future Asana mentions from one sender, on one task, or from that sender on that task. Assignment imports and writeback stay independent.

## 2.6.0

- Honor inbox ignore rules before importing assignments or routing mentions. Check each mention separately so other requests on the same task still arrive.

## 2.3.0

- Shows the Asana mark as its icon in 設定 → 擴充 and its settings entry (Atelier 1.32; earlier versions show the default glyph).

## 2.2.0

- Connect an Asana account with a vault item that holds its personal access token, chosen in Atelier's own picker (API 1.29). Rules, writeback and comments work as with OAuth, and no Asana app is needed.
- Switch a connected account to a vault item. Its rules, imported tasks and read comments stay; a previous OAuth grant is then revoked and removed. Connected accounts keep working without a change.
- A migrated version 1 rule that still had no assignee gets its account's user when that account is connected again.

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
