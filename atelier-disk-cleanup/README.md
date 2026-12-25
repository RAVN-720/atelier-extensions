# Atelier Automatic Disk Cleanup

This local extension provides Atelier's disk-pressure sampler, automatic cleanup task lifecycle, and persistent attention notices. It requires Atelier Extension SDK 1.12. The existing `diskCleanup.status`, `diskCleanup.saveSettings` and host-only `diskCleanup.check` procedures use it when enabled. A new installation begins with the automatic cleanup setting turned off. Existing installations resume the saved setting and history when the extension loads.

The five-minute monitor and manual check share one in-process guard. SQLite serializes cleanup task creation across processes and preserves the run and notice history. A simulated disk check uses the normal task lifecycle and skips automated file pruning. The extension delegates task creation, pickup, closure, and notifications to the host.

An open run exposes `chatWait` when its chat is waiting for account quota. It records when the wait began, account display names, and the next known reset. The monitor emits one notice when a wait starts and clears the state when the host reports an available account. Existing quota admission resumes the chat. A host with no current quota information preserves the stored wait across restarts.

Daily and host-triggered artifact retention, worktree retention and agent output archiving have their own independent entry points. The monitor runs those same paths at startup and on five-minute checks whenever free space falls below the host's cleanup start line (`pressureFreeBytes`). Older hosts without that line use 90% usage. Retention continues while a cleanup task is open or waiting for quota. The monitor uses the reading after retention to decide whether to open a task: free space below the host's disk warning line (`taskFreeBytes`), or 90% usage on hosts without it. It excludes automatic gains when measuring the task's result.

The monitor starts worktree retention on the same poll as release cleanup. If a release cleanup or output archive is still running at the next poll, only due worktree retention can start again. A busy lock, missing ownership data or missing extension leaves the monitor ready to retry. Ownership checks still precede every deletion.

An open task stores its pre-cleanup reading and reported bytes in SQLite. After an interruption or a failed reading, the next real check reconciles those bytes with disk-check history from the same interval. It deducts at most the measured gain and consumes the pending record in the same update. A failed resample postpones closure until a new reading is available.

A completed worktree pass saves its finish time in `artifact-retention/disk-pressure-prune.json`. This keeps the 30-minute interval across restarts. A busy or interrupted pass retries on the next check.

The extension contributes `atelier-disk-cleanup.settings` to the mobile
settings slot. The sandbox view reads the current measurement and cleanup
history, saves the automatic cleanup setting, and requests task navigation
through the host. It retains confirmed data during refresh and retries an
uncertain save with the same request identifier and payload.

Build the daemon and view entries with `npm run build`. With development
dependencies available, `npm run test:view` runs the view tests and
`npm run preview:view` opens a local preview using synthetic data only.
Append `?theme=dark` to the preview URL to inspect the dark palette. To run the migrated regression tests from an Atelier checkout, set `ATELIER_CORE_ROOT` to that checkout and use its Vitest and SQLite runtime:

```sh
ATELIER_CORE_ROOT="$PWD" npm test -- --run --config "$HOME/.codex/local-extensions/atelier-disk-cleanup/vitest.config.mjs" test/
```

## Disk accounting

Rust validates disk samples and decides the pressure thresholds, cooldown, history window and recovery deduction. The host reads one record at a time from each bounded history buffer and keeps conditional SQLite writes and cleanup actions in the daemon.

Run `sh rust/build.sh` with the Rust `wasm32-unknown-unknown` target installed to test the kernel and refresh the embedded module and checksums. Run `npm run build` and `npm test` afterwards.

Each sample and prune warning channel remembers only the last 128 distinct
error digests. An evicted warning can be logged again. Extension disposal stops
registered timers and invalidates in-flight checks without retaining idle services.

Rust decides whether to reopen a disk-pressure episode, hold it, or emit a single
notice. SQLite supplies the latest relevant timestamp and three existence flags
inside the original immediate transaction. Historical notice bodies are not read
for this decision. The host retains all filesystem and task operations.
