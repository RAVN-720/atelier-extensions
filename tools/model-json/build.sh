#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test reply.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 reply.rs -o "$tmp/reply.wasm"
sed "s|__WASM__|$(base64 < "$tmp/reply.wasm" | tr -d '\n')|" adapter.cjs > "$tmp/model-json.js"
for destination in ../../packages/atelier-prompt-scoring/dist ../../packages/atelier-workflow-translation/dist ../../packages/atelier-workflow-optimizer/dist/shared; do
  mkdir -p "$destination"
  cp "$tmp/model-json.js" "$destination/model-json.js"
done
shasum -a 256 reply.rs build.sh adapter.cjs ../../packages/atelier-prompt-scoring/dist/model-json.js ../../packages/atelier-workflow-translation/dist/model-json.js ../../packages/atelier-workflow-optimizer/dist/shared/model-json.js >reply.sha256
