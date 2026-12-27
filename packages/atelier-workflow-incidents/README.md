# Atelier workflow incidents

This extension runs the workflow incident detector (`workflow-incidents`): on
each daemon sweep it discovers Atelier stage and chat ends through the host database, optionally
reads native Codex rollouts, decodes and scopes their evidence, and asks Jev to
judge one pending end. A positive verdict or an avoidable question becomes, or
recurs on, a signal for the Atelier Owner. The extension has no runtime npm
dependencies.

The Atelier daemon retains everything else: the incident tables and settings,
budgets and the safety circuit, canonical source identity and redaction, accepted repair supervision, the
`workflowIncident.*` procedures, and circuit recovery tasks.

Unpack the archive into `<dataDir>/extensions/atelier-workflow-incidents/` and
add `atelier-workflow-incidents` to `enabled` in `<dataDir>/extensions.json`.
This package uses the feature API from Atelier SDK 1.9. Detection still follows
the persisted opt-in (`enabled`, off by default), `nativeSources` and the
circuit.

Disabling the extension stops discovery and Jev calls; `workflowIncident.status`
reports `detectorInstalled: false` and coverage stops refreshing. Existing
assessments, signals and accepted repairs are unchanged, and a latched circuit
still files its recovery task.

`npm run build` creates the CommonJS entry. The tests cover the decoder, native
scope and discovery, assessment, and the detector pass against a compatible
checkout: `ATELIER_CHECKOUT=/path/to/atelier npm run test:integration`, with a
Node runtime matching its SQLite module.

Version 1.1 uses detector contract version 2: the package owns Atelier discovery
and the avoidable-question classifier. Its installed content identity contributes
to core measurement provenance. The host refuses older detector contracts while
retaining all receipts, assessments and accepted repair supervision. Disposal
fences pending classifications and native cursor writes; a later compatible
activation can resume pending assessments.

Source-only integration tests use ATELIER_CHECKOUT aliases. They are not runtime
package imports; the bundle contains only package code and Node builtins. No
tests, type checking or runtime validation ran during the migration.

Version 1.2 ships the manual, model-free health probe (core `docs/workflow-incidents.md`):
`node "<dataDir>/extensions/atelier-workflow-incidents/scripts/workflow-incident-watch.mjs" [--stop]`.

Version 1.2.3 counts text in 4,096-code-unit windows and computes the retained evidence ranges in Rust. It keeps the established request budget, candidate order and prompt wording. The host copies the two chosen ranges only after sizing and materializes clipped cursor suffixes so larger rows can be released. Rebuild with `sh rust/build.sh` using Rust with the `wasm32-unknown-unknown` target, then run `npm run build`.

Rust classifies native event tags and terminal records. The Node host retains
redaction, session identity and filesystem ownership checks. Each read commits
its complete lines and cursor together. Queue writes consume one event at a
time, preserving rollback without accumulating a batch of evidence strings.

Rust classifies source exclusions and native replay scope from host-verified
facts. Discovery snapshots stage identities before writing receipts. Only
eligible stages load a bounded evidence record. Native header reads share one
64 KiB buffer per detector, erased after each read.

Version 1.2.6 streams chat evidence newest first. Rust distinguishes earlier
messages from current execution, identifies automated prompts, and limits the
retained history to 8,000 and 24,000 UTF-16 units respectively. The host still
redacts the chronological tails before handing them to the assessor.

Version 1.2.10 compiles fixed question costs and discovery queries at build
time. Rust accounts for each candidate and identity once, including the
different rounding rules for candidate selection and the final request.
The host keeps its JSON escaping, evidence redaction and transaction fences.
Run `sh rust/build.sh` with Cargo and the Wasm target after editing the
templates or Rust sources. Ordinary package builds use checked artifacts.
