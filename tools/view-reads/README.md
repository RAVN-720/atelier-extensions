# Browser read policy

Run `sh tools/view-reads/build.sh` with Rust 1.91.1 after changing the policy.
The native compiler emits a static JSON table. The low four bits hold the next
state. Higher bits tell the view adapter which effects to apply. Browser bundles
keep the same CSP and do not need a Wasm runtime for read scheduling.

The channel shares one in-flight receipt and keeps changes invisible until a
valid read completes. A hidden view invalidates old responses. The polling
adapter handles native visibility events, abort signals and timers. Timebox
keeps its existing stop-on-null contract. Run `node --test tools/test/view-reads.test.mjs`
to check the artifact and the lifecycle in the browser adapter.

Run `sh tools/view-reads/build-receipts.sh` after changing `receipts.rs`.
Asana Sync has explicit retries and non-settings responses. Disk Cleanup
replays pending saves only while active and revalidates each receipt.
The browser keeps payloads and request IDs local and uses the compiled
table to choose the action. Both settings views and the Matters and Usage
Analytics resource hooks share one visibility lifecycle per reader.
Confirmed queries retain at most 32 entries per bridge, independent of
each mounted reader's current snapshot.
