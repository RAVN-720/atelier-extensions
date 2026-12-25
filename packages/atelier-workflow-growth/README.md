# Workflow growth

Optional evaluation scoring, growth evidence policy, budget validation and optimization proposal construction. The host retains graph editing, authorization, immutable evaluation snapshots, optimization request receipts, task creation transactions and receipt recovery.

The `workflow-growth` feature is required for new scoring, budget changes and optimization work. Removing it does not erase historical evidence or prevent replay/cancellation of existing request receipts. The package never owns a database connection.

Source tests include portable scoring cases and host integration cases. Integration source resolves host imports through `ATELIER_CHECKOUT` and the included Vitest configuration. Run `npm test` for the policy cases and `vitest run --config vitest.integration.config.mts` with a compatible checkout for the host cases.

The `atelier-workflow-growth.panel` view owns workflow/stage performance, intervention budgets and the optimization dialog. The host supplies a bounded modal shell and canonical workflow navigation. SDK 1.15 durable drafts isolate pending commands by package and daemon URL; acknowledged persistence precedes submission. Legacy connection keys retain their original requestId and authority, and the host can still read/cancel those receipts when the package is absent. Unscoped legacy keys migrate only after the current authority matches.

`npm run build:view` creates the offline browser bundle; `vitest.view.config.mts` declares the migrated UI test sources. View source has no runtime imports into the core checkout.

## Rust scoring policy

Run `sh rust/build.sh` with Rust 1.100.1 and the wasm32-unknown-unknown target to run the native tests and regenerate the embedded policy. The package build verifies the source and artifact digests. The module imports no host functions. Its records use batch-local numeric identifiers, without task titles, node names, model names or stage output. The host restores snapshot metadata and inserts each snapshot through the existing transaction.

The Rust planner streams up to 64 snapshots per page through a guest private to each backfill. Nested inserts cannot overwrite its cursor. The host retains input metadata and the caller's required evaluation history. Proposal selection walks backward only until the latest twenty matching evaluations are found.

Evidence enters Rust one row at a time. The planner records every existing ID for deduplication but retains only successful timed measurements for baseline lookup. It indexes answers on arrival, without a second serialized history buffer. The guest also supplies the optimization instructions and their ordered substitutions. The host binds text without sending names, identifiers or evaluation contents across the numeric interface.
