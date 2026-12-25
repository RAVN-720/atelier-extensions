# Task Suggestions for Atelier

This package supplies automatic task suggestions for the mobile quick-entry
surface. It combines optional screenshot recognition, eligible host routing
and structured title, priority and deadline choices. The host supplies the
model and authorizes any selected project and workflow.

Build and package with `npm run build` and `npm pack --offline`. Install the
unpacked package with the local extension CLI. Auto-routing also uses the
`atelier-jev-routing` decision provider. Quick entry can create a plain task
when the app host reports that automatic routing is unavailable.

The Rust scanner reads UTF-16 in 4096-unit chunks. It selects titles and deadlines without splitting the full screenshot transcript into lines. The Node bridge owns the host calendar, validation, OCR and model calls. Rebuild with Rust 1.91.1 and the wasm32-unknown-unknown target using `sh rust/build.sh`, then `npm run build`.
