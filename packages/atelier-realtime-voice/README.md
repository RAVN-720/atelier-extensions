# Realtime Voice

Optional Atelier realtime signaling adapter, API 1.14.0. Contributes `realtime-voice`; no process starts until an authorized host caller requests a session.

## Boundary

- This package owns Codex app-server initialization, realtime JSON-RPC, SDP answer correlation, transcript alias decoding, dictation/conversation prompts, current selectable voices, and provider usage parsing.
- `RealtimeVoiceHost` supplies an account-bound process capability, working directory, selected voice, and canonical usage receipts. Account selection, credential environment filtering, process admission, disabled-account checks and durable usage storage remain in the host. The capability is backend-only and never sent to views or clients.
- The host keeps microphone permissions, native hidden windows and shortcuts, generic WebRTC offer/answer, PCM playback/capture, bounded mobile session maps, recorded Blob/provider/request identity, cancellation, and retry restoration. Existing subscription/Hex routing identifiers and the legacy `cove` setting default remain compatible.
- Client events are `voice/error`, `voice/closed`, `voice/transcript/delta`, `voice/transcript/done`, with normalized role/text/delta fields. Raw SDP/usage/provider fields are not broadcast. The normalized done text includes provider partial fallback when necessary.
- Each bridge pins its account/process binding. Concurrent starts on one bridge are rejected without disturbing the first; stop during initialization terminates that process. Disabling an account still allows teardown. Package disposal releases all bridges.
- Missing/disabled package causes new subscription requests to fail explicitly; existing saved recordings, provider selection and usage receipts are retained. Hex remains a separate optional provider.

## Build and sources

`esbuild src/index.ts --bundle --platform=node --format=cjs --target=node22 --outfile=dist/index.cjs` produces the standalone backend bundle with no runtime imports into Atelier. Package using `npm pack --ignore-scripts` after building. Voice contracts come from type-only imports of the vendored SDK. It is a build dependency only.

`test/voice.integration.test.ts` carries the prior provider lifecycle/authorization source, using `ATELIER_CHECKOUT` aliases for the real host boundary; `events.test.ts` and `usage.test.ts` are package-local protocol cases. Core retains native capture, mobile recovery and one fake-provider wiring suite. `npm test` runs all three with `ATELIER_CHECKOUT` set.

Version 1.0.3 uses Rust for transcript event selection and usage aliases. Strings and provider identifiers stay in the host. Each bridge keeps one active usage counter, drops partial transcripts on teardown and assigns separate fallback IDs to late usage. Rebuild with `sh rust/build.sh` using Rust with the `wasm32-unknown-unknown` target, then `npm run build`.

Version 1.0.7 moves receipt routing and pending-session cancellation into the Rust dispatcher. A terminal notification for the starting session invalidates its offer even if the SDP answer arrived first. The host keeps promise and timer ownership, records the final usage and releases the thread. A late event addressed to another thread cannot cancel the current offer.
