# Atelier Project Timeline extension

The Projects page workbench: the timeline of each project's tasks with status
filters, sort, zoom, density, the project column, the task list with its status
digest, and the tray of hidden projects. The timeline policy (which tasks show,
their status, bars and groups) lives in `view/project-timeline.ts`.

Requires Atelier Extension API 1.12. The package contributes one isolated
browser view and needs no runtime dependencies. The archive ships the compiled
browser assets.

```sh
npm run build:view
npm run test:view
npm pack --offline --ignore-scripts
```

The view specs render the workbench against a mock host bridge.

## Browser view

The manifest registers `atelier-project-timeline.workbench` with one read-only
procedure grant, `projectTimeline.read`. Its input is
`{ deleted?: string[], completed?: boolean }`. It returns the projects, the live
tasks and their workspace items, each project's count of work waiting on the
user, and, when `completed` is set, the finished history. Deleted ids are left
out of every list. Hosts with sub-projects also return `subProjects` and each
task's `subProjectId`; without them the view groups nothing.

The host owns navigation, the open task panel, the owner agent chat, the
clipboard and task deletion. It passes string params:

| Param | Meaning |
| --- | --- |
| `projectId`, `projectRequestId` | Search target and unique request nonce; both must be nonempty strings. Each new nonce selects, unfolds and positions the project, including hidden/closed projects. Reads may finish later; manual selection supersedes pending or applied requests. Missing params preserve the normal view. |
| `openTask` | The task the host shows in its panel |
| `deleted` | JSON array of task ids deleted on this client, not yet read back |
| `completedRevision` | Changes when the finished history changes; the view reads it again |
| `agentName`, `agentUnread`, `agentAsk` | The owner chat's name, unread count and pending question |
| `sideClosed` | Any new value closes the view's side panel (the host's Escape) |
| `height` | The page height in CSS pixels |

The view emits:

| Event | Value |
| --- | --- |
| `openTask` | Task id to show in the host panel |
| `closeTask` | None |
| `openFull` | Task id to open on its full page |
| `copyTitle` | Title to copy (at most 500 characters) |
| `focus` | The picked project id, or `null` for all projects |
| `side` | The side slot `{ panel, task, mode, left, top, width, height, raised }`, where the host draws its panel; `raised` asks the host to hide it while a view menu is open |
| `escape` | None; nothing in the view was left to close |

Layout (column and panel widths, density, the open panel, hidden projects, and
whether grouping by sub-project is off) is extension-scoped device state, at most 100 hidden ids. The host imports the
pre-extension local value `atelier.projects.layout.v1` on first access.

## Sub-project groups

A project with sub-projects shows one row per group in tree order (未分組
last; a project none of whose shown tasks sits on a node draws as before). The
column row folds the group and controls its list of rows, which the group's
name labels; with the column collapsed each open group's line carries its name.
A folded group is one bar split by status with `名稱 · N 項 · 完成 M`. Each
group's finished tasks (a done parent counts only when nothing under it is
open) sit behind one `✓ 已完成 N` chip, counted in last-level tasks like the
header, unless a search, 隱藏已完成, 需處理 or any status filter is on. Below
40% zoom every group shows as its bar; zooming back restores the user's folds.
A search opens the groups holding its hits, and a sub-project's name or prefix
finds that group's tasks. The tree rules are ported from Atelier's `src/shared/sub-projects.ts`.

The Rust compiler in `rust/status.rs` resolves all 256 precedence combinations for timeline status, filtering, minor tasks, attention and grouped counts. Run `sh rust/build.sh` to test and regenerate the checked view data. The browser collects live stage flags and combines child summaries into their parents without flattening each subtree.
