# Atelier Linear release extension

Provides scoped issue and comment reads, confirmed comment creation, issue
completion, and private screenshot uploads for the Atelier release lifecycle.
Requires Atelier Extension API 1.5.0.

## Build and test

Run with Node.js 22 or later and npm.

```sh
npm test
npm run test:pack
npm pack
```

Tests use synthetic credentials, mock GraphQL and asset responses, and a
temporary archive for package activation.

## Local installation

Extract the archive into `<dataDir>/extensions/atelier-linear-release/` on the
daemon host. Make the daemon user the owner of the directory and its files
with no group or world write access. Add `"atelier-linear-release"` to the
enabled list in `<dataDir>/extensions.json`. Restart the daemon and check
`/health.extensions`. The host supplies the resolved Linear key.

## Delivery contract

The release engine supplies the original issue, team and workspace IDs, plus
callbacks to check authority, reserve remote requests and record successful
readback. It persists the original issue scope and immutable effect intent in
its existing queue. The provider uses the error class supplied by the host for
retry, blocked and uncertain outcomes.

The host supplies a persisted comment UUID and frozen body. The provider
confirms delivery by reading the same UUID, issue, team and exact body. After
an uncertain response, reconciliation uses the same readback identity with the
host's existing effect. Issue completion verifies the same scope and reads the
completed state back before returning success.

An upload allocation returns a private asset URL and a separate signed PUT
destination. The provider calls the host checkpoint with the asset URL before
the PUT. The host records that URL together with the image hash. The provider
uses the signed destination and its permitted upload headers for PUT, then
reads the asset with the Linear key and verifies the SHA-256 hash. Signed URLs
stay in the upload request. An uncertain PUT is reconciled through the retained
asset URL and hash.

Requests use bounded responses, reject redirects and apply a 30-second
deadline, extended to 60 seconds for PUT. Optional caller cancellation
composes with these deadlines. The release engine decides when to reconcile
or retry an effect.
