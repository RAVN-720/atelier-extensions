# Atelier Workflow Translation

Install this SDK 1.9 extension to generate translations of workflow, step and skill prompts on demand. The translation job policy, language retention, prompt and reply handling, and retry and daily limits live in this package. Atelier supplies the scoped translation cache, queue, and quota-aware model call.

The package is separate from prompt scoring. Workflow prompts still use the original text, and saved translations and word marks remain available if this extension is removed. Existing switches `ATELIER_PROMPT_SCORE=off` and `ATELIER_WORKFLOW_PROMPT_SCORE=off` still disable new translations.

Build with `npm run build` on Node 22.13 or later. Run `npm test` to test the installed entrypoint with offline model and storage fixtures.

Version 1.1.3 uses the shared Rust scanner for model replies. Rebuild it from the repository root with `sh tools/model-json/build.sh` and the `wasm32-unknown-unknown` target before rebuilding the three consumers. The generated scanner is bundled into the extension.

The Rust policy owns scheduler admission, wake coalescing, quotas and retry
timing. Node owns timers, model calls and storage. Rebuild the embedded module
with `sh rust/build.sh` (Rust 1.91.1 and `wasm32-unknown-unknown`), then run
`npm run build` and `npm test`.

Version 1.1.5 parses row IDs and normalizes multiline replies in a linear Rust scan over UTF-16. Each field is wiped after use. Fields longer than 4,096 units use a separate Wasm instance so subsequent replies keep a small working buffer.
