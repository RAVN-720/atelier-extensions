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

## Browser view

The manifest registers `atelier-matters.panel`. The browser script and stylesheet
load inside the workspace's isolated extension frame. Desktop uses `mode: 'list'`
and controls the selected `projectId`. Mobile uses `mode: 'detail'` for the selected
matter. The bridge exposes the list, detail, and mark-seen procedures. The view
sends host events for selection, confirmed detail, returning, and opening the
monitor conversation. The host owns the attached Canvas surface and navigation.

`npm run build:view` bundles the browser program and stylesheet into `dist/`.
