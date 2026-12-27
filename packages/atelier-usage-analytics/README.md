# Atelier Usage Analytics

This optional Atelier SDK 1.18 extension owns the usage ranking and hourly quota pacing calculations and dashboard for the desktop and mobile clients. The daemon supplies read-only range projections, provider account rules, quota gains, and the existing alarm receipt.

The `atelier-usage-analytics.panel` view reads ranking, pacing, and account labels through the sandbox bridge. Its chart and ranking retain confirmed values while the workspace refreshes. The only navigation events are `openTask` and `openChat`, which the workspace handles.

Both analytics RPC names keep their existing response shapes on a clean host. Ranking gives empty entries and pacing gives the requested hourly range with missing samples and zero recorded work. Installing the extension adds the view and restores the analytics against the same history.

With the package development dependencies available, run `npm run build` and `npm pack --offline --ignore-scripts`. The archive ships `index.cjs`, the built views in `dist/` and this README, with runtime and browser dependencies bundled. Install it on an Atelier host with SDK 1.18 or later.

Run the browser view tests with `npm run test:view`. To run the backend regression tests with temporary SQLite fixtures, use the Atelier checkout as the core root:

```sh
ATELIER_CORE_ROOT=<core checkout> npm run test:integration
```

Version 1.2 also provides `efficiency.tokens` and the `atelier-usage-analytics.efficiency`
view for desktop and phone. The report measures exact tokens, delivered work,
model mix, rework and coverage over the existing request and delivery ledgers.
The extension queries these read-only host sources. The daemon continues to
capture usage and delivery receipts independently so re-enabling the report
can read the same history.

Version 1.3 follows the core rename of the user's chat usage kind to `user_chat`; core moves stored request kinds on start.

### Intake calibration and delivery trend (1.5)

The hourly panel plots task tokens (uncached input plus output). Its legacy per-point field uses scored tasks on both sides. Ranking still uses provider weights.

Efficiency replays each task against the preceding 30 days of already delivered work. It requires ten prior tasks with positive recorded usage, intact intake dimensions summing to the original score and estimates predating credit. Closed tasks use only usage through credit. Later conversations cannot change their forecast or training cost. No task trains its own estimate. Current project and workflow family stand in for intake metadata. Historical reports can change with corrected attribution or metadata. Unscored tasks, missing creation times and targets older than 60 days are excluded. This is retrospective analysis, not a frozen dispatch quote.

The reference is the workspace median tokens per original point times the intake points. The forecast averages this rate and the median rate of eight nearest tasks. Distance sums absolute point and dimension differences, plus two for each mismatch of project and workflow family. More recent deliveries break ties. Calibrated points express the forecast in units of the workspace rate and can exceed nine. Neither the original score nor delivery credit or scheduling changes. The paired weighted absolute percentage error is total absolute error over total observed tokens, available for at least five comparable deliveries. Open tasks are tracked separately. The largest positive differences show the largest identifiable step, rework and retry shares. These are investigation leads, not causal findings.

Each trend bar divides tokens for the trailing seven days of live deliveries (including covered duplicates) by net v2 credit for those same deliveries. At least five positive-credit tasks are required. Totals above the chart retain v1 credit, adjusted for rework and reopens.

## Rebuild the analytics kernel

Run `sh rust/build.sh` with Rust and the `wasm32-unknown-unknown` target installed. This runs native tests, rebuilds the embedded module and updates checksums. Then run `npm run build`. The package build checks both Rust sources and the embedded module before bundling.

The host reads the ledger, identifies accounts, maps display labels, preserves locale ordering and supplies alarm gains. Rust computes ranking, hourly summaries, forecasts, calibration errors and trend windows from numeric rows. The adapter releases the instance after errors or when its linear memory exceeds 8 MiB.

### Delivery groups

Rust credits each delivered task to its project and tier, then allocates points to lanes and models by headline tokens. Cache-only tasks keep their cached input in the unknown groups. The host executes read-only SQLite queries and supplies dimensions and display labels. Task parts remain adjacent in the numeric input, so a group only needs the most recent task ordinal to count distinct tasks. Module memory is reused only when idle and below the retention limit.

The Rust kernel groups stage attempts and routed cells using dense local
IDs. Text stays on the host. A delivery report reads each task assessment
once and caches each selected profile only until that report returns.
SQLite returns one forecast detail row per selected task, breaking ties
between equally costly named steps by node ID.

The efficiency report consumes the kind and model windows through synchronous `iterate` when available, falling back to `all` on older hosts. Rust maintains fixed counters for seven kinds and the two subagent populations. Model and overhead rows are copied directly into the response. No database cursor crosses an asynchronous boundary.

The efficiency report streams calibration observations, overrun details and live deliveries when the host exposes a cursor. Older hosts retain their array reads. Rust validates the numeric samples on arrival, keeps only accepted records and updates rolling delivery buckets directly. Task labels stay on the host. A single 32-bit rank per task preserves the host locale's ordering after the cursor closes. Each report owns its Wasm instance, including during nested reads and errors.

Pacing folds quota samples and work into the displayed hours directly. The gain algorithm still receives the full sample window from the host, but the guest no longer needs a second packed copy of samples or work.

The step report interns identifiers once. Rust freezes the first assignment
per visit, then falls back to the last record assignment, node assignment,
profile or host assessment. Each report owns these indexes. Neither attempts
nor retries multiply ledger charges by the number of assignments.
Delivery metadata streams when supported. Rust counts tasks and ranks groups
in stable order, with thin groups following the larger samples.

Hosts with `pacingRows` send the numeric bucket, tokens and optional points
directly to the Rust hourly accumulator. Legacy hosts still supply
`pacingWork`; a failed read is propagated without a second query.

Rust selects task, chat and automation identities, orders account projections and keeps the first account inline per group. Only final ranking entries receive fully formed display labels. The host bridge keeps the first original label and opaque identifiers, closes each synchronous cursor before returning and supports both legacy array and compact usage hosts.


The Rust build compiles the 15 report queries and positional fallback columns
into one plan. Calibration and rolling delivery reads use the same time
windows as the numeric kernel. Only the host's visit and emission predicates
are inserted at runtime. Report data remains bound through SQLite parameters.
The package build verifies the SQL templates, compiler, generated plan and
embedded Wasm together.
