# Context Experiments

Queue scheduling, primary comparisons, guardrail verdicts,
automatic keep/revert policy and hourly controller. Registers `context-experiments`.
The host calls its controller explicitly; activation does not start work. Disposal
and daemon shutdown stop the timer and invalidate suspended stamp reads. Concurrent
sweeps share one promise. Unknown measurement provenance cannot start a switch or
apply an automatic verdict.

The compatible host supplies `ContextExperimentHost` and `ExperimentVerdictHost`.
All checkout imports in package source are type-only. Canonical records, request
fingerprints, replay completion receipts, allowlisted switch writes and explicit
keep/revert remain in core. New enqueue/register/replay requests require this feature;
prior request receipts and stored results survive removal. Frozen request normalization
retains old windowDays, guardrail and verdict compatibility.

Before writing switches, the host records a durable intent. Startup completes exactly
that recorded intent even without this package. No fresh scheduling occurs without
this package; previously applied switches remain visible and can be explicitly reverted.
The switch file allowlist is fully validated before any filesystem mutation. Stamp
reads are followed by state/overlap checks before queue activation or live registration.

## Seeds

The package ships no seeded experiments. A host lists its own in its profile
(`context.profile()`, SDK 1.17), contributed by another package under this
package's ID:

```json
{ "seedExperiments": [{ "requestId": "seed:stage-outputs-window", "slug": "stage-outputs-window",
  "title": "Stage previous-outputs window", "hypothesis": "…", "switch": ["STAGE_OUTPUTS_WINDOW_ON_FILE"],
  "scope": "stage", "primaryMetric": "first_request_input", "expectedEffect": "…" }] }
```

Each seed is an `experiment.enqueue` input, or a register input when `startedAt`
says its switch already went live. A `switch` entry names a host switch constant
(`*_FILE`) or a switch file. Seeding is idempotent by `requestId`: a seed that was
canceled or settled is never recreated, and rows already registered stay.

Version 1.1 follows the core rename: the user's chat usage kind is `user_chat` and
the guardrail counters read `counters.user`.

## Build and test

The Rust verdict engine computes pooled comparisons and rate regressions. SQLite rows for
the guardrail windows are streamed by the host. Regenerate the embedded module with
`npm run build:rust` (Rust 1.91.1 with `wasm32-unknown-unknown`) before bundling.

Run `npm run build` to verify the Rust source and bundle `src/index.ts`. Pack with
`npm pack --ignore-scripts`; the package ships `index.cjs` and this README. Tests run
from the source tree with `vitest.integration.config.mts` and `ATELIER_CHECKOUT`.

The Rust evaluator pools guardrail observations in 30 baseline date slots
and one watch total per metric. Host calendar helpers assign the dates.
Each report owns its counters and discards them on return.

Version 1.1.7 generates request and guardrail queries in Rust. The host
binds owner IDs and window parameters, streams the grouped summaries and
reuses at most two prepared statements per primary metric within a single
evaluation. Only fixed query fragments enter the 1 KiB Wasm scratch buffer.
