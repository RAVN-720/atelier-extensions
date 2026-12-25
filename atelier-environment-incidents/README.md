# Atelier environment incidents

This extension runs the environment incident observer (`environment-incidents`):
it reads new agent and chat transcripts, keeps only failures with current
execution evidence, asks JEV to triage and match them, and admits a repair task
through the host. The Atelier daemon retains the incident tables, mode and
circuit policy, admission barriers, closures, dependency links and resume
events. The extension has no runtime npm dependencies.

Unpack the archive into `<dataDir>/extensions/atelier-environment-incidents/` and
add `atelier-environment-incidents` to `enabled` in `<dataDir>/extensions.json`.
This package uses the feature API from Atelier SDK 1.9. Automatic intake still
follows the persisted mode (`off` by default) and the circuit breaker.

Disabling the extension stops collection and model calls. Existing incidents,
their blocked steps, closures and waiting tasks are unchanged; resolution events
recorded earlier are still delivered once when the daemon starts, and closing an
incident keeps resuming the work it blocked.

`npm run build` creates the CommonJS entry. The tests replay the 14 sanitized
storm fixtures and the daemon scenarios against a compatible checkout:
`ATELIER_CHECKOUT=/path/to/atelier npm run test:integration`, with a Node
runtime matching its SQLite module.

Version 1.0.1 restores omitted recovery, duplicate-fingerprint, invalid-match and
post-cooldown recurrence test sources. The host resume regression source retains
backoff and all recorded-model/vendor/slot cases. Tests remain unexecuted.

Version 1.0.4 streams nested transcript rows in their original order. Rust checks evidence freshness, scope, failure priority and creation limits. The host supplies pattern matches without copying transcript text to Wasm and retains transactional authority. Rebuild the embedded module with `sh rust/build.sh` using Rust with the `wasm32-unknown-unknown` target, then run `npm run build`.

The Rust observer policy selects message text or command output, checks end
offsets and bounds each sweep. SQLite filters completed cursors before the
host reads captures. The host still controls authorization, repairs and
observer disposal.

Version 1.0.6 streams the transactional recheck against the exact candidates
reviewed by the model. Rust owns the evidence patterns, bounded retry, history
reads, duplicate and cooldown checks, shadow policy and creation limits.
The host runs ECMAScript regexes on local text, closes the SQLite reader
before writing, and retains all host authorization and transaction checks.
