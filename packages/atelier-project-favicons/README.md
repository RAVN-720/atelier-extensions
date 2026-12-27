# Atelier Project Favicons extension

Discovers and refreshes project artwork in the background. The standard
CommonJS entry registers `project-favicons` with Atelier Extension API 1.9.0.
The package has no runtime npm dependencies.

```sh
npm run build
npm test
npm pack --offline
```

The host supplies project/resource reads, cached icon writes and invalidation,
change events, native icon search and decoding, and the existing Pixel and
monogram rules. The extension owns source selection, remote discovery,
address pinning, redirect and body limits, stale-result guards, and the
scheduled daemon refresh. The native decoder checks remote bytes before the
extension caches them. Direct manual icon selection and renderer display are
owned by Atelier.

The extension retains the same source order: an explicit native pin, a
checkout logo, the project site, a lesser native icon, the code host owner's
avatar, then a generated mark. The Pixel exception stays with the host's
identity rules. A successful cache entry is refreshed after seven days and a
miss after one day. The loop batches sequentially and invalidation fences
older asynchronous work.

Every requested URL and redirect is checked before connecting. The transport
uses the exact addresses permitted for that hop and keeps the original
hostname for HTTP and TLS. Reads have deadlines and byte limits. The feature
stops its timers and discards pending writes when Atelier disposes it.

The tests use in-memory host capabilities, fake fetch and DNS, and optional
loopback-only fixtures for the HTTP and TLS transport. Native file-root and
decoder coverage remains in the Atelier host.

Rust reads declared icon links and sizes and checks IPv4 and IPv6 literals in
fixed-size buffers. The host parses URLs, resolves DNS and pins the approved
addresses for each connection. Rebuild the embedded module with
`sh rust/build.sh` (Rust 1.91.1, `wasm32-unknown-unknown`) before `npm run build`.

The Rust policy ranks source candidates and checks vendor and local name suffixes. The host retains WHATWG URL parsing, literal address checks through the existing Rust classifier and DNS pinning.

Version 1.0.9 enforces deadlines even when a DNS or transport adapter does
not handle cancellation. Disposal aborts pending transfers and releases
locked web streams. Rust checks declared image lengths and streamed chunks,
allowing only HTML to retain a truncated prefix. Pages and images share the
same redirect and final-URL checks.

Version 1.0.10 keeps a snapshot of the selected page, icon roots and ranked
avatars during a lookup. A resource edited in place invalidates a pending
result even before a replacement request starts. The lookup releases raw
resource rows before network I/O and compares source values directly.
