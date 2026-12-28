# atelier-owner-metrics

Owner metrics, scoring, work assessment and the analytics view for Atelier. Requires an Atelier SDK 1.17 host. Core keeps owner identity, chats, authorization, accepted request receipts, persisted metric rows and recovery; removing the package deletes no data.

The package owns policy and rendering. Metric samples and intake judgments use the loader's package/version/content identity, cross-reload host leases and stale-continuation guards. Missing metric policy does not run scoring.

The scoreboard streams stage attempts, asks and incident assessments from SQLite. It aggregates task reworks and tokens per completed task and reuses complete days for the seven-day rates. Rust classifies failures and retries, tests counter significance and applies the shared readiness rules for seven- and fourteen-day verdicts.

Rust compiles the work point queries, evidence limits and scoring rules during the build. Synchronization reads up to 2,048 eligible task IDs and origins per page, using the stable task rowid to resume as writes change eligibility. The host reads one complexity payload at a time and commits all pages together. Rust selects the delivery state and retry delay. Drift readings stream from SQLite.

Stage histories stream from SQLite. Rust tracks the current delivery and checks release evidence.
Deployment presence spans the workflow, while proof of success starts over at each new Dev head.
The host retains distinct checkout paths and the latest eight stage summaries, six test results and last verification for the prompt.
Raw outputs stay out of Wasm and are discarded as the iterator advances.

Rust computes the daily mood mean and pending count from numeric classifications. The host keeps full rows only for deductions and sorts those labels in display order.

Rust applies the mood retry and request limits. The host streams source keys and keeps at most the next thirty eligible entries in timestamp and locale order.
It reads chat and work-session content only for the selected batch, inside the same transaction. Eligible forms still need parsing to detect human text.
Login and secret-request responses remain excluded by the SQL query.

## Host data

- Owner days, quiet hours and day reports follow the host time zone (`context.timeZone()`). The view uses the browser's zone.
- Work points v2 compares each delivery with anchor tasks. A host supplies its own through a profile contribution (`contributes.profiles["atelier-owner-metrics"]`):

  ```json
  { "workPointAnchors": { "version": "anchors-1", "anchors": [{ "points": 1, "taskId": "…", "title": "…", "evidence": "…" }] } }
  ```

  Without one the package uses example anchors. `WORK_POINTS_VERSION` is the rubric plus the anchor `version`: changing the anchors, or the prompt with its `RUBRIC`, starts a new scoring version. Package releases keep it, and rows stamped with a package identity by releases up to 1.3.33 rejoin their standard on the next settle.

## Build and test

`npm run build` and `npm run build:view`, then `npm pack --ignore-scripts --offline`. The published package holds `index.cjs`, `dist/` and this README. Tests run from the source checkout with `ATELIER_CORE_ROOT` pointing at an Atelier core checkout.

The embedded Rust module computes attention, project weighting, medians, KPI windows, significance and rework eligibility. The adapter sends numeric data only and drops instances above 8 MiB after the call. During asynchronous sampling, each date retains six scalar metric values. Detailed reports remain owned by the host.

Run `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed after changing the kernel. It runs native tests and updates the embedded module and checksums. The package build verifies those checksums before bundling.

The Rust work-point ledger groups deliveries and deducts prior credits in rank
order. Each pass uses a fresh Wasm instance. The host maps task, evidence and
commit identifiers to numeric ranks and writes back changed rows only.

The engagement report streams ordered presence times and uses Rust counters
for sessions and capped deductions. Only numerical values enter the module.
The action projection skips message bodies. The report reads short labels,
while the classifier retains its full text and reply context.

The intake ledger uses the Rust metrics kernel for clamped points, rework
discounts, reopen decisions and retry timing. The host applies changes in
pages of 256 keys inside one transaction and retains the existing policy
identity checks for asynchronous assessments.

Form text is assembled only up to the limit for its consumer. Rust receives field lengths and progress counts only. Sign-in and secret responses remain excluded in SQL.

The KPI board streams credited work into one numeric Rust ledger. All rolling
and weekly windows read the same daily rows. The ledger belongs to one board
or one side of a bet and is discarded on completion or an interrupted read.
Project names stay on the host. Ties follow first appearance in each window.

Day and KPI views share one in-flight read and one confirmed snapshot per client and key. The Rust display compiler partitions the inactive cache across two dates, one scoreboard and the eight most recently closed owner profiles. Mounted readers remain pinned. Only active metrics from each profile are retained. Returning to an evicted profile starts a new read.
