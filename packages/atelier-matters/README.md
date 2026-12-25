# Atelier Matters extension

Provides temporary monitored projects, schedule policy, user-approved close and
reopen operations, notice and unread projections, and the desktop and mobile
Matter views. The package targets Atelier Extension API 1.17. Its CommonJS
service and bundled browser view have no runtime npm dependencies.

```sh
npm run build
npm test
npm pack --offline
```

Service tests use in-memory Node SQLite and temporary synthetic matter folders.
The browser view specs exercise the panel against a mock host bridge. Node.js
22.13 or later provides the SQLite test adapter.

The Rust module supplies the notice migration and summary queries, and derives the ASCII directory component after host Unicode normalization. List reads consume a synchronous iterator when available and close it before reading any log files. Earlier hosts use the existing array interface.

## Host contract

The manifest declares the `matters` feature. On activation, the package
registers `createMatterService`, `createMatterStore`, and `migrateMatters`
through `context.features.register`.

The host retains project, conversation, schedule, and interaction ownership.
`migrateMatters(database)` adds only the existing `matter_notices` table and
its index. The package uses the existing project kind and status columns,
rows, paths, IDs and timestamps. A reinstallation uses those records directly.

`createMatterService(host)` accepts a synchronous SQLite adapter
(`prepare`, `exec`, and `transaction(work)`), the data directory and an
optional clock, plus the host's existing creation-receipt, chat defaults,
schedule, interaction and event functions. The adapter and those functions
must share the same SQLite connection so the receipt writes, matter project,
conversation, and monitor are committed together. Run the migration before
calling the service. A read-only consumer can use
`createMatterStore({ database, dataDir })` with the same database interface
for schedule and chat-rail projections.

The host applies procedure permissions, dispatch policies and the
user-answer authority checks. The package supplies the existing form request
and verifies the answer belongs to the Matter before closing it. It stores
the Matter instructions and log under `<dataDir>/matters/` and reads the
`<dataDir>/matters-off` switch. The upstream schedule runner continues to
own turn admission, wake-up, execution and recovery, and both clients
continue to use the existing RPC and state-payload shapes.

Log headings use the host's time zone (`context.timeZone()`). A close entry
reads `使用者確認結案`. Logs written before close markers may name the user
instead; they count as closed only when a profile package contributes
`{"userName": "<name>"}` for `atelier-matters`.

## Monitor policy

Read the matter folder's `AGENTS.md` for the matter, identifiers, sources,
done condition and notify rule. Read the recent entries in `log.md` too.

- `matter.notify` takes `{projectId, title, message}`. Real changes include
  approval, closure, a deadline, an amount change or a received reply.
  Use a short title; the message says what changed or what the user must do.
  A run with no real change or needed decision/action stays quiet and only logs.
- When the done condition looks met, `matter.proposeClose` takes
  `{projectId, reason}`. The user's answer resumes the monitor session.
  Call `matter.close` with `{projectId, interactionId}` only after they choose
  結案; use the answered interaction's ID.
- Always finish with `matter.scheduleNext` using `{projectId, runAt, reason}`.
  `runAt` is epoch milliseconds, clamped to 15 minutes through 7 days.
  Choose the interval from the sources, including promises such as "within 15 days":
  - 1–4 hours after an action expecting a reply, or near a stated deadline.
  - 12–24 hours while waiting on a slow party.
  - 3–7 days when the other side gave a far date.
  If the call is omitted, Atelier re-arms the check at +24 hours.

## Browser view

The manifest registers `atelier-matters.panel`. The browser script and stylesheet
load inside the workspace's isolated extension frame. Desktop uses `mode: 'list'`
and controls the selected `projectId`. Mobile uses `mode: 'detail'` for the selected
matter. The bridge exposes the list, detail, and mark-seen procedures. The view
sends host events for selection, confirmed detail, returning, and opening the
monitor conversation. The host owns the attached Canvas surface and navigation.

`npm run build:view` bundles the browser program and stylesheet into `dist/`.

Version 1.2.9 parses log headings, markers and brief sections and builds the timeline in Rust. Each document uses its own short-lived Wasm memory. Node supplies the current time zone and materializes only selected display fields. The numeric scheduler and timeline matcher retain no document text. The list preview reads a bounded UTF-8 suffix and preserves the previous 8,192 UTF-16 unit limit. Rebuild with `sh rust/build.sh` using Rust with the `wasm32-unknown-unknown` target, then `npm run build`.

Matter details read log files in 64 KiB chunks, up to the file size at open.
The Rust parser carries the current heading and first-line marker across chunks.
Scratch space scales with the longest individual line. The returned timeline still
contains every displayed entry.

Rust owns monitor rearming, wall-time resolution, read plans and attention flags. The bridge uses the host ICU rules and the existing statement API. Project-list reads consume an optional synchronous iterator inside the call, with the original array API on older hosts. Rebuild the service with `sh rust/build.sh` followed by `npm run build`.
