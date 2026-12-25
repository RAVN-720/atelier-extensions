# Atelier Timebox

The Timebox extension provides planning drafts, day plans, the current block,
completion and replanning, editable and repeating calendar items, learning,
project scheduling rules, and plan-to-calendar synchronization. It preserves the
existing `timebox.*` RPC shapes and the original `timebox_*` SQLite records.

Use the archive with Atelier extension SDK 1.17 or later in the same major
version. Dates and times of day follow the host's time zone
(`context.timeZone()`); the views use the browser's. Unpack it into `<dataDir>/extensions/atelier-timebox/` and add
`atelier-timebox` to `<dataDir>/extensions.json` under `enabled`. The daemon
user owns the installation. Start Atelier normally to load it with the existing
database. There are no runtime npm dependencies to install.

The sandboxed `atelier-timebox.panel` view contributes the phone's Today page
and the desktop day panel. It owns editing, report and replan previews,
schedule rules, and calendar selection. It requests only the declared
procedures through the host bridge. Requests that use idempotency retain their
command identity across unknown transport failures.

The desktop `atelier-timebox.badge` view displays the current block and the
available focus actions. It emits `calendar` to toggle the panel and `replan`
to open the existing proposal flow for a report or extension.

For the desktop panel, use `params.mode = "desktop"` and optionally set
`params.height` to the available number of pixels as a string. A badge can
request a replan using `params.replan`, a JSON intent with a unique `id` and
`kind` of `openReport`, `report` (with `text`), or `extend` (with
`blockId` and `minutes`). Each intent is handled once in the panel's session.

The host owns desktop panel closing and opens the declared authorization endpoint through the view bridge.

The host supplies its own Drizzle query builder, Timebox table handles and
operators. It also supplies read-only planning observations, task completion,
model decisions, calendar sources and the event bus.
The extension's additive migration runs in a host transaction on first use.
Removing it leaves the stored plans, settings, proposals and calendar links
available for the next time it is enabled. Google authorization and calendar
selection still use the separate Google Calendar extension.

With the development dependencies available, run `npm run build` to bundle the
CommonJS daemon entry and browser assets, then `npm pack --offline
--ignore-scripts`. Run `npm test` for the SQLite-backed planning and calendar
regressions and the pure planning rules in `test/shared/` and `npm run test:view` for the browser view regressions. The tests
use isolated fixtures and injected providers.

## Browser preview

The old core URL `/test-fixtures/timebox-phone.html` moved into this package.
With the development dependencies installed, start the preview from the package
directory:

```sh
npm exec -- vite --config view/test/vite.config.mjs --host 127.0.0.1
```

Open `/view/test/timebox-phone.html?timebox=focus&frame=390x844`
on the dev server. The fixture uses the standalone view and sample day. Use
`theme=dark` for the dark preview or `mode=desktop&google=needs_reauth` to
inspect the desktop calendar. `window.__atelierTimebox` switches scenarios in the preview frame.

## Scheduling kernel

Rust computes interval availability, buffered gaps, focus splits, fragment packing, badge state and calendar recurrence. The import-free Wasm module also parses local UTF-16 reports and durations, classifies open work, checks blocking states and retry deadlines, and learns estimates from up to ten recent records. Each draft queries override counts once per kind without reading more than the decision threshold for each class. The host retains time zone conversion, persistence and calendar access. This package supports hosts with daily planning enabled. It does not register on hosts that have removed that feature.

Run `sh rust/build.sh` after editing the kernel with the Rust `wasm32-unknown-unknown` target installed. The script runs native tests, builds the embedded module and updates checksums. Run `npm run build`, `npm test` and `npm run test:view` to verify the extension.

Replanning sends numeric block slots and event timing to Rust once per preview. The guest holds meetings and settled blocks fixed, moves focus parts in order, fits fragments in the remaining gaps and ranks deferrals. The host formats the comparison, keeps original titles and IDs, and supplies a new ID only for an insertion. No schedule changes are applied during a preview.

Rust chooses how to synchronize an event with its original calendar and bounds its finish minute. After a provider call, the host refreshes the individual link by block ID and date so concurrent changes are visible without reading the full day for each block.

The add and resize planner uses numeric slots in Rust. It refreshes meetings, validates edits, ranks pending and existing blocks, inserts rest periods and returns ordered preview operations. The Node binding assigns opaque IDs and formats labels after copying the result, so a nested preview cannot overwrite its caller's output.
