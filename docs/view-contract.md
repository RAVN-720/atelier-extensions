# Extension view contract

Applies to every view in package.json and extension.json, including settings, dialogs, auxiliary panels, task details and workspaces.

## Phone layout

- At 320 and 392 CSS pixels, test both languages with long names, the software keyboard, open menus, and larger counts. Fit the entire menu inside the visible viewport. Wrap toolbars, constrain fields and keep selected tabs reachable. Use a dedicated scroller for wide timelines, tables and tab strips.
- Allow 44 px targets for mobile actions and 16 px text in inputs. Keep destructive consequences and permission errors visible.

## Data and motion

- Read display-safe confirmed data through view-ui/confirmed.ts in parallel with the live query. Include the entity, filter and paging identity in the query key. The host isolates the connection, member, view and version. Device-only views can render local state directly.
- Ignore a late cache hit after a confirmed response or scope change. Compare data before updating. Preserve confirmed content, focus, scroll, selections and unsent edits during refresh. Show a skeleton only without a confirmed value. An empty list is a confirmed value.
- Save only confirmed display data. Keep credentials, action payloads, editable drafts, executable documents and transient authorization out of snapshots. Never treat a preview as authorization for a command. Keep restricted data such as live Slack conversations in scoped memory only.
- Wrap background reads in trackRead with a stable channel key. Automatic retries share the same deadline. The host shows only a quiet network icon after sustained delay and clears it on success. Show actionable errors for permissions and writes separately.
- Use stable React keys and data-append-key for changing rows. Namespace IDs across lists in one frame. Use data-append-scope for filters. Custom transitions may use useAppend for retained geometry. Animate additions and removals only, keep departing elements inert and honor reduced motion.
- Prove cached reopening with the live read held, unchanged data, failure, delayed warning, recovery, insert/remove, filter changes and a late disk hit. The distribution check inspects both manifest formats after build. Classify local-only or retired views explicitly and test their data boundaries.
