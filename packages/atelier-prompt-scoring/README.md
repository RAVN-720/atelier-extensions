# Atelier Prompt Scoring

This package contributes the `prompt-scoring` feature to Atelier SDK 1.17. It runs the instruction-corpus score, its audit calibration, and the daily and debounced score scheduler. The host supplies corpus discovery, model calls, quota availability, and persistence for score runs, verdicts, and owner state. The package does not need direct access to the daemon database or model credentials.

When the host reports an unreadable corpus source, the run records `source_unavailable` and keeps that source's previous rules in its snapshot. Restoring access compares the returned text with that baseline; an outage contributes no `rules_lost`. Worker names in global-file sources identify where the text was read while retention matches the same file across worker changes. The optional `pointers(corpus)` host callback runs before scoring and can report unavailable path checks.

A rule in the previous snapshot that no current source keeps word for word is looked for in every current source of the run: code-injected shared text, extension package instructions, docs, global files and workflow text. A strict lexical match (same conditions, numbers and code spans) marks it `rules_moved` with old and new location. Otherwise the scorer offers the meaning judge up to three current texts that hold the rule's numbers, code spans and enough of its terms; a rule split into neighbouring bullets is offered as one text. If the judge names one that keeps the action and every condition, approval, limit, exception and party, the rule is `rules_moved` ("Same meaning: old → new. Nothing to restore.") and leaves `rules_lost`. A rule with no such text, a `none` answer, or no judge counts as lost. A question the daily budget cannot fit keeps the rule in the baseline without counting it and marks the run partial; after 14 runs without an answer it counts as lost.

Calibration (`promptScore.calibrate`) runs against a synthetic fixture set about example projects. To calibrate against your own audit set, contribute it from a profile package: `"contributes": { "profiles": { "atelier-prompt-scoring": "profiles/atelier-prompt-scoring.json" } }`, where the file holds `{ "calibrationFixtures": { "contradictions": [], "layering": [], "duplication": [], "clarity": [], "sections": [], "precision": [] } }` in the shape of `CalibrationFixtures` (`src/prompt-calibration.ts`, with an example in `src/audit.json`). A profile missing any of the six lists is ignored. Results from different fixture sets are not comparable.

Use the standard Atelier extension installer with the local package archive, then restart the daemon. Previously recorded scores, calibration results, and verdicts use the same storage. `ATELIER_PROMPT_SCORE=off` stops automatic scoring, and `ATELIER_PROMPT_CONFIRM=off` disables the second judge. The optional corpus scorer does not control workflow prompt editing, delivery, or translation. Workflow prompt scoring currently uses the host's score pipeline and shares this feature's persisted budget and verdict cache conventions.

For development, use Node 22.13 or later. Install the development dependencies, then use `npm run build` to emit the CommonJS entrypoint and `npm test` to exercise the scorer and service offline with synthetic judges and isolated SQLite. `npm run test:integration` runs the host-integration tests against the core checkout named by `ATELIER_CHECKOUT`.

## Candidate ranking

Rust keeps an inverted index, one row of overlap counts and a heap of the best candidate pairs. The host supplies normalized terms and shingles, run membership, document-frequency logarithms and locale ordering of the established pair hashes. Each pass has an isolated instance. Scorer v17 retains the previous question versions for cached judgments.

Rust indexes bundle membership and streams one row of co-bundled rules at a time. The index retains the memberships and one row even when every rule shares a bundle. Pending conflict questions and cached coverage remain separate and can still grow with the pair count.

Edit the synthetic examples in `rust/audit.json`. After changing those examples or the kernel, run `sh rust/build.sh` with Cargo and the Rust `wasm32-unknown-unknown` target installed. This runs native tests, expands the shared blocks and rules into `src/audit.json`, and updates the embedded module and checksums. Then run `npm run build` and `npm test`.

Version 1.4.3 uses the shared Rust scanner for model replies. Rebuild it from the repository root with `sh tools/model-json/build.sh` and the `wasm32-unknown-unknown` target before rebuilding the three consumers. The generated scanner is bundled into the extension.

The server reads prompt structure and language with the shared Rust scanner in
`tools/prompt-read`. Rebuild with `sh tools/prompt-read/build.sh` from the
repository root (Rust 1.91.1, `wasm32-unknown-unknown`), then rebuild both
prompt scoring and workflow optimizer. The browser view uses its own reader.

Corpus paragraph boundaries and source lines are read in one Rust scan. Scoring thresholds, fixtures and evidence are unchanged. Rebuild with `sh rust/build.sh` after editing the paragraph reader.

A scheduled scoring pass keeps at most eight eligible jobs. The Rust selector preserves queue order for ties. Proposal bodies load after eligibility checks. The inspection API still returns the complete queue.

Rust classifies workflow sentence prefixes, preserving UTF-16 length limits, and renders scored skill rows. Only a short prefix is copied for long sentence classification. Output buffers are wiped after decoding.

The Rust exit matcher builds a single UTF-16 index per workflow score. It
skips values longer than any sentence, excludes shared and current-step exits,
and preserves insertion order when multiple exits match. The score view
uses the host's Intl locale data for script matching and retains label
priorities only for the current workflow.

Placement calibration now shares the compiled scorer with the paragraph reader. Rust defines the 26 placement fixtures, generates the judge inputs during the build, and computes the second ballot and outcome counters with one bit per fixture. The host keeps per-call ballots across asynchronous model calls. A missing second answer counts as missing, a disagreement does not flag a move, and alternate steps remain a separate question. Run `sh rust/build.sh` to regenerate the fixture JSON and kernel together.

The Rust section reader buffers at most one 600-code-unit paragraph of
group coordinates between chunks. Longer paragraphs stream groups as they
close. Fenced rows remain visible but do not become clarity or scoring
rules. The host keeps original source text and line numbers. The build
also derives audience labels and run slots from the block kinds used to
validate calibration fixtures. Scoring weights and verdict versions are
unchanged.
