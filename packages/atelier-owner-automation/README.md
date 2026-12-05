# atelier-owner-automation

Requires an Atelier SDK 1.17 host. Backend feature and analytics view are optional. Core retains owner identity, chats, authorization, accepted request receipts, persisted metric rows and recovery. Removing the package does not delete data.

The package owns policy and rendering. Metrics judgments use loader-owned package/version/content identity, cross-reload host leases and stale-continuation guards. Legacy rows remain readable. Missing metric policy does not run scoring.

Build `npm run build` and `npm run build:view`, then `npm pack --ignore-scripts --offline`. The package ships `index.cjs`, `dist/`, `scripts/` and this README; tests run from the source tree with ATELIER_CORE_ROOT pointing at a core checkout.

Version 1.3 follows the core rename of the user owner: scope `user`, wake reasons `user_waiting` / `user_mood`, the `user_message_moods` table, owner state keys `owners-user-*:` and the `OWNER_USER_CHARTER` export. Core moves rows stored under the old names on start.

## Accepted-work recovery

Core owns persisted monitor execution, original script deadlines, trigger delivery receipts, and both legacy and pending wake settlement. This package selects new work and creates monitor requests; removing it does not abandon accepted work. Version 1.1.1 delegates accepted script launches, monitor timers and wake settlement to the host.

## Friction audit

Version 1.2 ships the model-free friction audit that @dispatch and @prompts run in their daily reviews (rules: core `docs/workflow-friction.md`). It calls only read procedures on a loopback daemon and writes the checkpoint named by `--state`:

```sh
node "<dataDir>/extensions/atelier-owner-automation/scripts/workflow-friction-audit.mjs" --state <checkpoint.json>
```
