# Firebase Push for Atelier

This extension supplies the `mobile-push` feature through Firebase Cloud
Messaging. The daemon manages device registration, delivery holds and receipts.
This package routes the notification to the existing iOS app and classifies
provider errors. It preserves the existing `ATELIER_FIREBASE_PROJECT_ID`
opt-in and uses Application Default Credentials on the daemon host.

Build with `npm run build`, verify with `npm test`, and pack with
`npm pack --offline`. The archive bundles the messaging dependency.
Install the unpacked package using the Atelier extension CLI and restart the
daemon. Existing device registrations and delivery receipts remain in use.

Every message sets `mutable-content`, so the iOS notification service extension can draw the sender. The daemon supplies `senderId`, `senderName` and a short-lived `avatarUrl` for owner messages; `thread-id` is the conversation or task id. A host that supplies none of these keys gets the same plain notification as before.

The bundled SDK initializes on the first send. Rust defines the allowed data keys and classifies error codes without accessing tokens, credentials or message bodies. Rebuild the embedded policy with `sh rust/build.sh` before `npm run build` when its source changes.

The Rust policy selects the first matching application, supplies the APNs envelope and controls which fields are copied. The SDK bridge resolves credentials and sends only after the synchronous selection has returned. A failed or nested operation restores the previous binding before any asynchronous delivery.
