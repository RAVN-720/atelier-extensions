# Atelier TestFlight extension

Verifies a declared TestFlight build against a successful upload receipt and
App Store Connect. It uses the existing `testflight` deployment target ID
and needs Atelier Extension API 1.2.0.

## Build and test

Run in this directory with Node.js 22 or later and npm.

```sh
npm test
npm run test:pack
npm pack
```

Standalone tests use temporary receipts, synthetic App Store Connect
responses, and ephemeral P-256 keys. The pack test extracts a temporary
archive and activates it without an Atelier source checkout.

## Local installation

Extract the archive into `<dataDir>/extensions/atelier-testflight/` on the daemon
host. Make the daemon user the owner of the directory and its files with no
group or world write permission. Add `"atelier-testflight"` to the enabled list
in `<dataDir>/extensions.json`, then restart the daemon and check
`/health.extensions`.

The extension reads the existing `~/.config/atelier/testflight.json` and its
`privateKeyPath`. Keep both files private and outside the package. Provide
`keyId`, `keyType` (`individual` or `team`), and `privateKeyPath`. Team keys
also require `issuerId`. Use a read-only App Store Connect key. The extension
signs a short-lived ES256 token locally and makes GET requests only.

A Review declares a target identity with `bundleId`, `version`, `build`, and
optionally the App Store Connect `appId`. Set `evidence.receiptPath` to an absolute
path under daemon-provided agent outputs or the project's absolute
`TESTFLIGHT_RECEIPTS_DIR`. Legacy labels using
`Name — bundle.id / version (build)` also supply the identity.

The receipt must contain the merge commit, matching version and build number,
`status: uploaded`, and `steps.upload: passed`. The matching App Store Connect
build must be `VALID` and unexpired. Missing builds and processing builds wait.
Unavailable local receipts or keys produce a manual checklist. Contradictory
or unsuccessful provider evidence blocks the deployment check. The verifier
supports single-repository publications on the default branch.

Atelier's iOS signing, packaging, upload, and artifact cleanup run through
its existing TestFlight release script. Tester assignment and device
installation require separate evidence.
