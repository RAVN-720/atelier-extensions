# Activity history

Owns ten-minute desktop history, seven-day retention, action-recording enablement and the daily reflection prompt. The feature registers contract version 1 with `policy(now)`, `context(manifest, screenshots)` and `recordActions`.

The daemon publishes a validated `activityHistory.policy` descriptor with the loader's package/version/content identity. The desktop host owns bounded availability polling/recovery and native capture mechanics; without a valid descriptor it schedules no capture. Capture starts and writes recheck the admitted identity; runs never overlap and stop invalidates in-flight writes. Desktop action recording expires without a recent descriptor. The host retains credential-screen suppression, sanitization, private writes and existing daily paths. Removal does not delete legacy history.

Run `sh src/build.sh` with Rust 1.100.1 and the wasm32-unknown-unknown target to test and regenerate the CommonJS adapter. The host formats the local date and supplies the private paths. The module has no imports. The package build checks the source and artifact digests, and `npm test` tests the distributed entry point.
