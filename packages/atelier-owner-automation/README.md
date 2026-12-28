# atelier-owner-automation

The Rust wake policy partitions mood history into adjacent windows of up to six hours, widening them to cap each pass at eight reads.
Only the first matching conversation ID and 80 UTF-16 units of each requested message survive the read.
The classification cursor and output order are independent of message timestamps.

Requires an Atelier SDK 1.18 host. Backend feature and analytics view are optional. Core retains owner identity, chats, authorization, accepted request receipts, persisted metric rows and recovery. Removing the package does not delete data.

The package owns policy and rendering. Metrics judgments use loader-owned package/version/content identity, cross-reload host leases and stale-continuation guards. Legacy rows remain readable. Missing metric policy does not run scoring.

Build `npm run build` and `npm run build:view`, then `npm pack --ignore-scripts --offline`. The package ships `index.cjs`, `dist/`, `scripts/` and this README; tests run from the source tree with ATELIER_CORE_ROOT pointing at a core checkout.

Version 1.3 follows the core rename of the user owner: scope `user`, wake reasons `user_waiting` / `user_mood`, the `user_message_moods` table, owner state keys `owners-user-*:` and the `OWNER_USER_CHARTER` export. Core moves rows stored under the old names on start.

## Project progress

Version 1.4 uses the optional host methods `dueProjectProgress` and
`projectProgressBrief`. A project owner wakes for open `project_progress`
signals outside quiet hours, at least three hours after the last successful
progress wake. Quota, admission, single-run and failure
controls apply. Core marks the signal IDs delivered
when the run succeeds. Ordinary task updates advance the task cursor silently,
including on older hosts.

The owner acts on each signal itself or through the responsible parent and
records the outcome after checking evidence. Set `ATELIER_OWNER_PROJECT_PROGRESS=off`
on the daemon to stop new progress wakes.

Version 1.6 removes the daily wake count. A wake starts for something new: a
changed task state, a new signal, alarm, score or mood, or the day's review.
Failed wakes in a row wait 15 minutes, doubling to 4 hours. An older host keeps
no count and gets a fixed 2-hour wait. A prompt score that stays as low as at
the last wake is not news.

### Daily workflow review

Version 1.5 supports scheduled reviews for extension owners. Workflow Optimization contributes a workspace-wide @workflow owner. Project owners continue to receive their own progress signals.

## Accepted-work recovery

Core owns persisted monitor execution, original script deadlines, trigger delivery receipts, and both legacy and pending wake settlement. This package selects new work and creates monitor requests; removing it does not abandon accepted work. Version 1.1.1 delegates accepted script launches, monitor timers and wake settlement to the host.

## Friction audit

Version 1.2 ships the model-free friction audit that @dispatch and @prompts run in their daily reviews (rules: core `docs/workflow-friction.md`). It calls only read procedures on a loopback daemon and writes the checkpoint named by `--state`:

```sh
node "<dataDir>/extensions/atelier-owner-automation/scripts/workflow-friction-audit.mjs" --state <checkpoint.json>
```

Version 1.5.1 evaluates wake intervals, linked task changes, score drops, reminders and mood ranges in Rust. Only numbers and boolean flags cross the boundary. The host keeps admission, message text and durable cursor updates. Rebuild with `sh rust/build.sh` using Rust with the `wasm32-unknown-unknown` target, then `npm run build`.

Version 1.5.2 computes the signal count, cursor, limited examples, coalescing and coverage timing in Rust without copying the entire backlog. The host still loads open incidents and advances the cursor only on commit.

Version 1.5.3 uses the optional bounded signal reader for scheduled wakes and both owner ledgers. Earlier hosts keep their full reader and use Rust to select the same samples, timestamps and counts.

Rust checks project ambiguity, host timeout bounds, review times and wake
backoff. Owner sweeps check only the first row beyond the rotation threshold. The host
retains opt-in checks, owner creation, admission and wake settlement.

Run sh rust/panel.sh after editing rust/panel.rs to regenerate the browser labels, active status rules and rate display plans. Run the usual catalog generator for translated text.
