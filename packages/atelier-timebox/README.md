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

When the Routines extension is enabled, the host sets `params.routines =
"true"`. The panel can then read `routine.today` and emits `openRoutine`
with `{routineId, date, today, at}`. The host owns routine navigation, desktop
panel closing, and opens the declared authorization endpoint through the view bridge.

The host supplies its own Drizzle query builder, Timebox table handles and
operators. It also supplies read-only planning observations, task completion,
model decisions, routine projections, calendar sources and the event bus.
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

Open `/view/test/timebox-phone.html?timebox=focus&routine=progress&frame=390x844`
on the dev server. The fixture uses the standalone view and sample day. Use
`theme=dark` for the dark preview or `mode=desktop&google=needs_reauth` to
inspect the desktop calendar. `window.__atelierTimebox` and
`window.__atelierRoutine` switch scenarios in the preview frame.
