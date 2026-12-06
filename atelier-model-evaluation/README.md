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
dependencies. The migration intentionally did not execute tests or typecheck.
