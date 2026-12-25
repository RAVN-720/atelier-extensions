# Quota policy

Optional automatic sprint timing, pacing alarms, reminder rules, cause summaries and settings controls. Core retains account admission, raw samples, manual overrides and durable notification receipts. Removing the package disables automatic decisions and pace holds without erasing legacy override/receipt files. Manual choices remain actionable through the existing authorized system procedures.

The backend receives read-only facts and a pure usage-gain function. The browser uses only manifest-declared procedures through the sandbox bridge; settings writes retain the existing patch/receipt validation. Contracts mirror the host DTO; no package runtime imports the core checkout. Versions before contractVersion 1 are unavailable.

Build the two explicit compile-only scripts before `npm pack --ignore-scripts`. `npm test` runs the integration tests against the compatible checkout named by `ATELIER_CHECKOUT`.

## Rust pacing policy

Run `sh rust/build.sh` here after editing `rust/pace.rs`. It runs the native tests and regenerates the embedded Wasm and build checksums. Use Rust 1.91.1 with the `wasm32-unknown-unknown` target. The normal package build checks the sources and artifact before bundling so distribution runners need no Rust toolchain. The synchronous SDK bridge supplies the ordered account samples and the host's gain callback. The Rust module controls sample eligibility, interval coverage, rate calculations, cap handling and alarm thresholds. The bridge formats notifications for the Node host.

Alarm evidence uses a Rust sweep of timestamp-grouped start and end counts. SQLite provides read-only facts and reduces sub-agent counts before they cross the host boundary. A run finishing exactly at an hour boundary is absent from that hour.

The Rust observation policy in `rust/observations.rs` consumes ordered samples directly. Only an unordered host history needs a sorted copy. Each poll gets its own Wasm instance, so a nested gain callback cannot overwrite another account's projection. Run the same build script after changing either Rust module.

The alarm snapshot streams stage concurrency events into the Rust hourly sweep
and reads change records incrementally on hosts with read-only SQLite cursors.
Version 1 hosts with only `all()` still use their original row arrays. Cursor
errors end the snapshot without replaying a partial read.
