# Model Evaluation

Optional fixed benchmark fixtures, grader and text-only runner; task-vector classifier;
natural-task trial selection, evidence settlement and promotion; benchmark comparisons.
The package registers `model-evaluation`. It has no autonomous timer.

The compatible host supplies typed `BenchmarkHost` and `ModelRoutingPolicyHost`
contracts from Atelier. Only type imports reference the checkout; the shipped bundle
has no runtime dependency on core. Runtime/model authorization, canonical resolver,
request receipts, admission and budget, immutable assignments, incumbent retry,
legacy node fingerprints and recovery writes remain host-owned. Removing this package
stops new evaluations and sampling; existing receipts and explicit stop remain usable.

The loader's package ID, version and full content hash participate in preset hashes.
Trials also persist this identity. Unknown or changed provenance cannot sample,
automatically settle/promote, or automatically resume legacy paused trials. Existing
assignments are not rewritten. Re-evaluate and explicitly stop/restart affected trials.
An already admitted benchmark may finish under its captured policy identity.

Offline build: use a compatible checkout's esbuild to bundle `src/index.ts` with
`bundle: true`, `platform: node`, `format: cjs`, `target: node22`, `outfile: index.cjs`.
Pack with `npm pack --ignore-scripts`. Test sources were transferred with the policy;
`vitest.integration.config.mts` needs `ATELIER_CHECKOUT` and the checkout's development
dependencies.
The Rust kernel builds the fixed catalog and prompts from `rust/presets.json`,
checks exact answers and literal edits, and decides bundle results. The host
normalizes JavaScript JSON values, hashes each catalog entry with the current
package identity and runs the CLI calls. A separate synchronous Wasm grader
clears its input and drops its instance on traps or memory growth beyond 2 MiB.

The Rust module classifies evidenced task assessments, summarizes benchmark usage and checks whether an independent verifier is downstream. It receives interned workflow node IDs one edge at a time and retains graph memory only during trial validation. The host owns database operations and model calls.

After changing the kernel, use `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed, then `npm run build` and `npm run test:integration` with the checkout above.

The Rust kernel decides trial eligibility, evidence precedence and promotion.
The host streams verifier IDs in time order and reads one routed output at a time.
A later rejection still overrides an earlier approval.
