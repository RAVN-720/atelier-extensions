# View catalogs

Edit a package's `messages.json` and run `node tools/catalog/generate.mjs`. Commit the source and its generated `messages.compiled.json` together. The package view imports only the compiled data. The Rust compiler runs under Node during catalog generation and verification. No executable compiler or Wasm is included in the view.

When changing `compile.rs`, use `sh tools/catalog/build.sh` with Rust 1.91.1 and the wasm32-unknown-unknown target, then regenerate catalogs. Run `node --test tools/test/view-i18n.test.mjs` to verify both locales, substitutions, whitespace and live locale changes.

The workflow editor stores named labels, patterns and count clauses in `packages/atelier-workflow-optimizer/view/page-labels.json` as Traditional Chinese and English pairs. Use the same generator after edits. Each plan clause must include its own count exactly once. Rust emits every combination of nonzero counts.

Edit owner prompts in `packages/atelier-owner-automation/charters/*.txt` and regenerate the catalogs. The Rust compiler requires each named field exactly once. At runtime the host inserts values by position without interpreting them as more template syntax.
