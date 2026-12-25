#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test reader.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 reader.rs -o "$tmp/reader.wasm"
sed "s|__WASM__|$(base64 < "$tmp/reader.wasm" | tr -d '\n')|" adapter.cjs > "$tmp/prompt-reader.js"
for destination in ../../packages/atelier-prompt-scoring/dist/shared ../../packages/atelier-workflow-optimizer/dist/shared; do
  mkdir -p "$destination"
  cp "$tmp/prompt-reader.js" "$destination/prompt-reader.js"
done
cp editor.cjs ../../packages/atelier-prompt-scoring/dist/shared/prompt-text.js
shasum -a 256 reader.rs edits.rs build.sh adapter.cjs editor.cjs ../../packages/atelier-prompt-scoring/dist/shared/prompt-text.js ../../packages/atelier-prompt-scoring/dist/shared/prompt-reader.js ../../packages/atelier-workflow-optimizer/dist/shared/prompt-reader.js >reader.sha256
