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
