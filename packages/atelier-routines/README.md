# Atelier Routines extension

Provides the routine schedule, checklist, run history, guided training,
hologram, chat proposal cards, fixed Timebox rows, and reminder projections.
Requires Atelier Extension API 1.17 and Node.js 22.13 or later. The daemon
module and browser views ship as compiled assets with no runtime dependencies.

```sh
npm run build
npm test
npm pack --offline
```

The build compiles the daemon module and bundles the browser views. The
standalone tests use in-memory SQLite for the persisted service and jsdom for
checklist, training, hologram and proposal behavior.

## Host integration

The standard entry point registers the declared `routines` feature through
`context.features.register`. The host runs `migrateRoutines(database)` at database
startup before serving the procedures. This reuses the existing `routines`,
`routine_runs` and `routine_reminders` tables, columns, and indexes. The migration
is additive and repeatable.

```js
const { createRoutineService, createRoutineProjections } = feature;

const handlers = createRoutineService({
  database: () => database,
  broadcast: (name, payload) => hostEvents.broadcast(name, payload),
  ValidationError: HostValidationError
});

const projections = createRoutineProjections(() => database);
```

The service constructor is lazy and accepts an optional local clock `now()`. It
receives a synchronous SQLite adapter with `exec`, `prepare`, and the returned
statement's `get`, `all`, and `run`. The host controls database access and applies
its existing mobile procedure allowlist, mutation receipts and agent-only
restrictions on `routine.save` and `routine.archive`. A committed routine edit
emits `routine:changed` and `timebox:changed` in that order.

The host supplies a date to `routineBlocksOn(date)` and places the projected
rows on the Timebox day without saving them as plan blocks. A checklist update
therefore changes its progress without writing or revising the Timebox plan.
The host calls `deliverDesktopReminders(at, publish)` on its timer. The feature
claims each due routine/day in SQLite before calling `publish`.
`routinePhoneAttention(at)` returns the existing per-routine/day attention item
for immediate phone delivery through the host notification policy. Routine
data, reminders and occurrences all use the host's time zone, which the
extension reads from `context.timeZone()` at activation.

The host supplies the schedule timer, desktop events, phone push, and Timebox
placement. The extension contributes two sandboxed views.

- `atelier-routines.run` receives `routineId`, `date` (local YYYY-MM-DD),
  `today` (`'true'` or `'false'`), and `at` (epoch milliseconds as a string).
  The run view emits `back` to return to the day.
- `atelier-routines.proposals` contributes to `chat.footer`. It receives
  `chatId` and stays empty until there is a proposal or a confirmed acceptance.

Both views authorize only their declared procedures. Reads refresh on workspace
changes, foreground resume, and a one-minute interval. Commands reuse their
request ID after uncertain responses and keep their original mutation receipts.
