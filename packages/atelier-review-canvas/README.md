# Atelier Review Canvas replies

This extension projects waiting test reports and agent source canvases into
Review Canvas pages (`review-canvas-materializer`), and runs the reply queue,
per-canvas turns, owner recipients and image preparation (`review-canvas`). The Atelier daemon retains its Canvas
document and workflow state, review decisions, SQLite tables, the Codex and
Claude runtimes, each turn's canvas tools and MCP endpoint, project credentials
and producer inputs. The extension has no runtime npm dependencies.

Unpack the archive into `<dataDir>/extensions/atelier-review-canvas/` and add
`atelier-review-canvas` to `enabled` in `<dataDir>/extensions.json`. This package
uses the feature API from Atelier SDK 1.9. Existing jobs retain their IDs,
original user messages, responders, session generations and queue state.
Disabling the extension stops page publication and reply work; canvases
already published keep their pages, threads, decisions and attachments. Manual review and its current
revocation rules remain available. A mention entered with replies disabled
is recorded as a comment.

`npm run build` creates the CommonJS entry and the view; the package ships
`index.cjs`, `dist/` and this README. `npm test` exercises the worker
against a private SQLite fixture with scripted replies and images. For the
original daemon integration scenarios, use `ATELIER_CHECKOUT=/path/to/atelier npm run test:integration`
with a compatible checkout and Node runtime matching its SQLite module.
The integration suite mounts the actual extension in a temporary data
directory and replaces the native Codex runner with test fixtures.

The view suite (`vitest.view.config.mts`) needs a current core checkout: `ATELIER_CHECKOUT=/path/to/atelier npm run test:view`.
`view/test-view.mjs` runs it on that checkout's Electron as Node, whose ABI core's better-sqlite3 is built for, and pins React
to this package's copy. `npm test` runs it too when `ATELIER_CHECKOUT` is set and says it skipped it otherwise. Viewer cases
mount a chat's `HostCanvases` (a task's canvases have no viewer since 1.5.0); task decision cases mount core's `TaskDetail`.

## Review workbench (1.2.0)

The complete former `src/client/canvas` and `src/client/screens/canvas` workbench
ships in `view/src`. `view/index.tsx` adapts the package store to SDK 1.16 host
requests, events and workspace procedures. `view/SOURCE-MAP.txt` records the original
source ownership. No production import points at an Atelier checkout.

- Task pages (docs/task-pages.md): the view's snapshot reports every page of a task (name, kind,
  new replies, changed) for the host's tab strip, and `params.page` shows that page (canvas grid,
  Markdown doc, sandboxed HTML, extension data) in place of the list. `openPage` and `file` events
  ask the host to select a page's tab or open a file on that page.
- Task detail and task decision cards share a mount-scoped channel. Chat, owner,
  matter, timeline and mobile workspace entry points use the same contribution.
- The package owns drafts/outbox projection, viewer, crops, feedback, round and
  decision-sheet rules. Core retains canonical decisions and transaction receipts.
- Legacy IndexedDB/localStorage keys remain host-owned. Reads are awaited before
  decision-draft writes; failed restores block writes and decisions. Individual
  draft patches preserve concurrent windows' unrelated records.
- Fullscreen uses the existing iframe; microphone controls and durable transcript
  recovery belong to the host. The iframe receives confirmed text only.
- `view/test-setup.ts` supplies host storage to migrated store test sources.
  `vitest.view.config.mts` selects migrated store, screen and daemon integration
  sources. `view/ui-harness.tsx` mounts the package view/store against the real
  host task card in-process; host bridge isolation has separate source guards. No test execution or test discovery formed migration evidence.

Offline artifact procedure: compile backend and view with esbuild; emit the SDK
with TypeScript `--noCheck` (not typecheck); use `npm pack --ignore-scripts` and compare
all tar member bytes to the local package. Native fullscreen, audio, focus and phone
appearance remain unverified under this task's static-only acceptance.

## 1.3.0

The vendored core contracts in `view/src/shared` follow the core rename of the
user owner (owner scope `user`, `user_*` metric keys and run kinds, usage kind
`user_chat`, `owners.userDay`). The built entry and view are unchanged.

## 1.4.0

Task pages of kind `blocks` (core `docs/page-blocks.md`): a layout (`longform`, `dashboard`, `slides`,
`columns`) of typed blocks, drawn by `view/src/client/screens/pages/blocks/` in the app's tokens only.

- Layouts switch on the page's own width: the long-form table of contents from 960 px; dashboard spans,
  aligned columns and the diagram editor from 700 px (below it blocks stack, columns become cards and a
  diagram is view-only). Slides scale a 960×540 slide to the room and open large with 全螢幕.
- Chart series and the info hue are `--page-series-1..4` and `--page-info` in `blocks.css`, built from
  existing tokens; a theme overrides those variables. An `ext:<extId>/<name>` block shows its `data`
  in the generic output view.
- The person writes through three procedures the view's manifest now lists: `taskPage.edit` (a checklist
  tick, or the whole diagram after each completed gesture, on the newest revision known; a `changed`
  answer re-reads the page and replays the pending operations, naming the ones that no longer apply; a
  refused save is dropped and the diagram goes back to what was saved), `taskPage.answer` (an `ask`
  choice with the question and label `seen`; an unposted message is offered again) and
  `taskPage.sendEdits` (交給 agent; offered for local edits or the host's `handover` count). Only a write
  that made the next revision itself moves other diagrams forward; any other answer waits for the read.
  Writes show at once and are keyed for retries (`page-edits.ts`). A diagram holds at most 200 steps and
  400 connections.
- Pictures are the stored copies the daemon keeps in the revision (`Img.image`), read with `canvas.asset`.
- `view/preview/shoot.mjs` photographs every fixture page in dark and light through headless Chrome
  (`ATELIER_CHECKOUT=<core> node view/preview/shoot.mjs <out dir>`); the preview is not shipped.

## 1.5.0

A task's canvases are ordinary tabs (core `docs/review-canvas.md`, Canvas tab): `CanvasBoard` lays every page on one
plane and takes comments only. Left drag pans with momentum, ordinary wheel/trackpad scrolling pans, Cmd/Ctrl + wheel or a pinch zooms, a right click or a long press
comments on a spot, a right drag or a long press and drag on a region. 「送給 agent」 posts the comment, its crop and a
ref line to the task's step chat through the `stepMessage` host request and drops its item; unchecked it stays open
and rides on the person's next decision. The task decision no longer opens a send sheet (removed): every exit carries
the open items as listed. Chat, owner and matter hosts keep the viewer. The board asks the host to fill the panel with
a `layout` event; older hosts size it to 320 px.

## 1.6.0

- A `diagram` block is an Excalidraw editor (`DiagramBlock.tsx`): its tools and shortcuts, zh-TW, the host's light
  or dark theme. The page's steps and connections load as bound shapes and routed arrows (`connector` in
  `diagram-model.ts`); after that the editor owns the drawing and saves it whole once it rests
  (`taskPage.edit` op `{ kind: 'diagram', drawing }`, core limit 2000 elements / 160 KB). Loading, selection and
  scrolling are not edits. Narrower than 700 px it is view-only; 全螢幕 edits at any width.
- With a mouse, dragging empty canvas (or anything while Space is held) moves the view and Shift+drag draws a
  selection box (`diagram-pan.ts`); Space over the drawing never scrolls the page. 全螢幕 moves the one editor
  into a fixed layer and back, keeping its view, selection and undo; Esc closes it when nothing is selected.
- Pictures (`image`, `gallery`, `compare`) open full size on tap through the host's media viewer (`media.ts`).
- A `compare` block switches between the drag slider and side by side (對照方式).
- `view/bundle-options.mjs` holds the esbuild options the build and the preview share; it stubs Excalidraw's
  mermaid import, fonts and locales other than en and zh-TW to stay under the 2 MiB script limit.

## 1.6.4

- Canvas pages may carry a `frame {x, y, w?}` (core `CanvasFrame`, world pixels; `w` 200..4000, default 1000): `boardLayout`
  draws a framed page there at its own width (pictures scale to it, words wrap at it); the other pages keep the grid,
  counted over them only, below the framed pages from their left edge. The plane is shifted to start at 0,0 and the
  camera follows that shift. Overlap is allowed; later pages draw on top and are hit first.
- On a canvas page's newest revision the page name drags its board (snapped to 8 px) and the handle on its right edge
  sets its width; release saves with `taskPage.arrange`, now in the view's procedures. The board stays where it was
  put until a read at or after the saved revision arrives; a refusal or a failed call puts it back with 「沒有存到位置」.
- `view/preview/shoot.mjs <out> board` photographs an 11-row canvas placed by frames (`view/preview/board-preview.tsx`).

## 1.6.5

Canvas wheel navigation uses explicit modifiers instead of guessing the device from scroll magnitude. Ordinary wheel and trackpad scrolling always pan (pixel, line and page units); Cmd/Ctrl + wheel and pinch keep zooming at the pointer.

## 1.7.0

- Needs Atelier SDK 1.19.0: the view declares the `drawio` capability, and the host passes the bundled draw.io
  editor's address in `state.drawio.url` (`drawio-url.ts`). Hosts without it (the phone) show the diagram read-only
  (`drawio-preview.tsx`, shapes, text and connectors of the first page).
- A `drawio` block on a blocks page is the bundled draw.io editor in a frame (`DrawioBlock.tsx`), spoken to over its
  JSON embed protocol (`init` → `load`, `autosave`, `merge`). Each change is saved `SAVE_AFTER_MS` after it rests
  (`taskPage.edit` op `{ kind: 'drawio', xml }`, retried after 1 s and 3 s); the host merges a stale base by cell and
  answers with the merged file, which goes back into the editor with draw.io's own `merge`. An agent's newer version
  is merged into the open editor the same way, keeping the cells the person is changing, and 「agent 剛更新了 N 個圖形」
  lists what came in. 匯入 / 匯出 .drawio read native files (compressed pages are expanded, `drawio-file.ts`) and
  save the file through the browser; 交給 agent hands the changes over (`taskPage.sendEdits`).
- A canvas board item `drawio: {page, block}` shows that block as a card at the board width (`boardLayout`,
  `hitDrawio`). A double click edits it in place in the same editor (「編輯中 · Esc 結束」, other boards dim);
  Esc on the board, the badge or a click outside ends it. Esc typed inside the editor frame stays in draw.io.
- The page and the card share one session per diagram (`pageEdits(store, canvasId)`): one place edits at a time,
  the other says 「這張圖正在另一處編輯」 with 在這裡編輯, and a save still waiting when an editor closes is sent.
- A change not yet saved is kept on the device under the view's own window (`setDrafts`, key
  `drawio:<canvas>/<block>/<window>/<session>`) and counts as kept only once the write resolves; a refused write shows
  未儲存 with 再試一次, which writes the same change again. A reloaded or newly opened view takes over the drafts of
  closed windows (`draftWindow`, `takeDrafts`) and merges them by cell; a held file over a limit stays out of the
  editor's comparison baseline until it is corrected.
- `view/drawio-fake.ts` stands in for the editor frame in the view's tests.

## 1.7.1

- Canvas viewer pictures stay fitted to their container. Individual zoom buttons, keyboard shortcuts,
  modified-wheel zoom and pinch zoom are removed from evidence, grouped and source pages.
- A second pointer cancels drawing or page swiping without posting a comment. A later single-pointer
  gesture works normally; tall phone pictures still pan vertically and pages still swipe horizontally.
- Board navigation and the host media viewer keep their existing controls.

## 1.8.0

Telling the agent about a blocks page, as in the workflow prompt editor (core `docs/page-blocks.md`, Comments and Text edits).

- A click on a sentence or a selection of words opens a popover over them (`feedback-ui.tsx`): 告訴 agent posts a
  comment anchored to those words in their field (`taskPage.comment`, now in the view's procedures; anchor
  `{ pageId: 'blocks', blockId: <field path>, shape: { kind: 'text', quote, prefix, suffix } }`, a selection across
  fields keeps to the first). A click beside the words of a block comments on the block; 留言 in the page bar lists
  every open comment and takes one on the whole page.
- Open comments mark their words (CSS highlights `bk-comment`, placed again after every change, `comment-anchors.ts`);
  a comment on a block shows its count at the block's corner. A thread shows who said what, whether it reached the
  conversation (再送一次 with the same request id), a reply box and 已解決 (`canvas.removeThread`). A comment whose
  words are gone says 原文已改.
- 編輯 in the popover edits that field in place (`fields.tsx`, every field of core `TEXT_FIELDS`): a contenteditable
  drawn from the field's Markdown with the renderer's own elements and read back per block, so untouched blocks keep
  their source exactly (`text-edit.ts`). Typing is saved `SAVE_AFTER_MS` after it rests and when the field closes
  (`taskPage.edit` op `{ kind: 'text', path, before, after }`), never during an input method's composition. A field
  changed meanwhile keeps the person's words and offers 用我的 / 用新的. Text edits reach the agent only through
  交給 agent in the page bar (`taskPage.sendEdits` without `blockId`; local saves, else `handover.text.pending`).
- Checklist words are a text field: the box alone ticks.
- Selection and 告訴 agent work at phone width; editing in place is checked on desktop only.
- `view/preview/shoot.mjs <out> feedback` photographs the popover, an open thread and a field being edited.

## Reply scheduling

The Rust scheduler admits one responder per canvas, up to three canvases per host and twenty messages per turn. The daemon owns authorization, durable state and cancellation. Each pending turn has one completion listener across repeated queue wakeups.

After changing the scheduler, use `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed, then run `npm run build` and `npm test`.

The same Rust module parses message recipients once per queued message, skipping code and email addresses. The host resolves active owners and retains its existing fallback rules. Inputs larger than 4096 UTF-8 bytes use disposable Wasm memory.
Rust normalizes page keys and fallback identities and numbers duplicate digests in producer order. The host still supplies the digest function.

Canvas reply attachments are authorized by the host for the current canvas before staging.
The Rust decoder reuses a 64 KiB buffer for canonical base64. The host clears it before
yielding or closing the file, and keeps Node decoding for noncanonical inputs from older hosts.
This avoids allocating a second full-size binary payload alongside the encoded image.

The reply scheduler snapshots ordered job IDs before writing back. Only admitted jobs retain their responder data across the pass. Rust resolves pending and failed recipients in a single pass. The host and view share document helpers and contracts.

Report ordering uses the Rust page kernel. The host interns exact case IDs and hashes page identities synchronously. Rust resolves duplicate producer ranks, stable ties, grouped section indices and remaining display order. Only page IDs and a compact display plan need to survive picture copies. Rebuild and run native tests with `sh rust/build.sh`.

Report materialization uses Rust to walk previous blocks only when a current side requests a picture. Slots identify requested images, with the last prior image winning on duplicate IDs. Host bindings retain the original paths, copy files with a pause between operations and release the temporary planner before the first asynchronous copy.

## 1.8.14

- Index current revision anchors once per image staging pass. Each historical revision still comes from the host and each picture still requires verification.
- Import the two task and transcript types directly. Retire the unused bridge and its transitive copies from the view source map.
