# Atelier Workflow Optimizer

This SDK 1.15 extension generates proposals for workflow, step and skill prompts from drafts, held decisions and scoring findings. It applies deterministic proposals directly and uses Atelier's scoped model callback for the items that need model text. The host owns actor permissions, model budgets and cancellation, saved proposal receipts, and application and undo transactions.

Install the package locally through Atelier's standard extension installer. Drafts, saved proposals and manual editing remain available when the extension is absent. The extension does not need a translation or scoring extension installed and can read saved translations through the host.

Build with `npm run build` on Node 22.13 or later; it uses only this package's devDependencies. The build bundles the backend and the minified editor. The server bridge ships with source-level API declarations. The extension repository checks every declared view asset against the host size limits when it stages and verifies the package. `npm test` runs the planner and model-protocol tests; `npm run test:view` runs the view tests against a core checkout (`ATELIER_CHECKOUT`).

The package retains independent planner/model-protocol and view test sources. Test execution and runtime validation are separate from this offline build.

## Shared editor

The prompt view uses `@atelier/prompt-editor` from the versioned archive in
`vendor/`. Atelier owns its source in `src/client/prompt-editor`; generate it
with `npm pack ./packages/prompt-editor` in the core repository. Update this
package's dependency and the workspace lockfile when adopting a new archive.
The extension owns prompt decisions, translations and draft merging; the shared
component owns editing, IME, undo and save lifecycle. No core checkout is needed
to build the extension. Core-backed integration tests use `ATELIER_CORE_ROOT`.

## Sentence comparison

The host supplies sentence ranges and applies UTF-16 edits. Rust assigns sentence IDs from bounded UTF-16 windows, verifying equality before sharing an ID. This avoids making a string for each side of a diff. The embedded Rust module matches equal ends, pairs the middle, resolves moved draft sentences using linked spelling indices and computes edit boundaries. It stores a rolling score row and one traceback bit per comparison cell, retaining the existing 1,100,000-cell cap. Custom equality callbacks use separate instances so nested comparisons cannot modify the outer buffer.

Run `sh rust/build.sh` with Rust and the `wasm32-unknown-unknown` target installed to run native tests and update the module and checksums. Then run `npm run build` and `npm test`.

Version 1.1.9 uses the shared Rust scanner for model replies. Rebuild it from the repository root with `sh tools/model-json/build.sh` and the `wasm32-unknown-unknown` target before rebuilding the three consumers. The generated scanner is bundled into the extension.

The server reads prompt structure and language with the shared Rust scanner in
`tools/prompt-read`. Rebuild with `sh tools/prompt-read/build.sh` from the
repository root (Rust 1.91.1, `wasm32-unknown-unknown`), then rebuild both
prompt scoring and workflow optimizer. The browser view uses its own reader.

The Rust optimizer groups moves by destination, gives explicit decisions priority and checks how many moves fit. It probes combined edits against the original missing-sentence count and keeps a blank in place of a dropped heading only when that rescues sentences. The host retains the actual text and refusal reasons.

The Rust optimizer merges overlapping instruction groups in their original planner order. It works on sentence and decision indices, without receiving prompt text. Run `sh rust/build.sh` after changes to the kernel.

The Rust scanner counts non-overlapping edits across UTF-16 chunks and
reconstructs translated draft groups. The host keeps Unicode casing and
passes the original sentence offsets. The build emits the installed entry
and the unchanged view without a second unshipped TypeScript compilation.

The server passes paired windows of up to 2,048 UTF-16 code units per string to Rust to locate edits. Offsets use the same units as editor selections, including when a window splits a surrogate pair.

The editor uses a Rust-compiled longest common subsequence table. Each transition advances four cells from a row of one-bit differences, or one reverse cell while locating ambiguous sentences. Only the packed forward rows, right edges and one reverse row are kept. Run `sh rust/alignment.sh` to test and regenerate the data without changing the browser content security policy.

Rust pairs headings by kind and text, checks the order of hidden regions and visible sentences, and indexes the final text for ordered readback. A failed lookup leaves the cursor in place. A readback instance can be reused only after its occurrence index has been cleared and only up to 256 KiB. Draft layouts are always private to the call. The view, permissions and host API are unchanged.

Version 1.1.26 uses the scorer's workflow prompt contract at build time. The two lists of layer and dimension keys are bundled into the editor. Either package can still be installed and run independently.
