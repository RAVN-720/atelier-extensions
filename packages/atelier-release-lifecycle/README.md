# atelier-release-lifecycle

Rust validates merge replay windows and selects the only resumable release position.
The host verifies the human approval, graph, consumed tokens, receipt and plan identity before any write.
Recovery reads at most two candidates in each state and fetches output only for the selected completed visit.
Review evidence resolves the newest record only after proving that all matching records came from one visit.

Release lifecycle engine for pinned release graphs (core `docs/release-verification.md`): merge-evidence handoffs, production and observation rounds, tracker effects (through `releaseTrackerProviders` such as `atelier-linear-release`), completion readback and rollout control. Requires an Atelier SDK 1.16 host.

Contributes the `release-lifecycle` feature (contract version 1). Core keeps the `release_*`, `workflow_replacements` and `workflow_replacement_audit` tables, the `releasePolicy` hook, the replacement guard, the procedure names and the evidence readers (`src/main/release-feature.ts`, `src/main/release-lifecycle-host.ts`). The engine runs only while a release policy is registered as well.

Without this package a registered policy serves nothing: its pinned graphs are unserved (no binding, results or completion), stage results cannot submit `releaseWait`, a task an earlier engine enrolled stays held, the lifecycle procedures refuse, and registered screenshots stay readable. Removing it deletes no data.

- `src/host.ts` binds the daemon's own database, error identities and deployment proof; nothing is bundled from core.
- Build: `npm run build` (bundles `src/index.ts` to a self-contained `index.cjs` requiring only Node built-ins).
- Test: `ATELIER_CORE_ROOT=<core checkout> vitest run` with the core's Electron runner (better-sqlite3). `test/release-policy.ts` serves the core synthetic policy with this engine.

## Release validation

The import-free Rust kernel checks UTC observation times, identifiers and
version syntax, locates evidence embeds and maps tracker identifiers to
environment names. The host resolves secrets, authenticates receipts and
owns SQLite transactions. It streams round JSON into the existing digest
in column and slot order. The same completed plan keeps its receipt.

Run npm run build:rust with Rust 1.91.1 and the wasm32-unknown-unknown target
to run native tests and regenerate the embedded module. The normal build
checks the SHA-256 list before bundling the extension.

The Rust admission policy receives only rolling reservation counts and runner occupancy. Circuit recovery snapshots blocked effect IDs within the repair transaction and reads one checkpoint per effect.
