#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/prompt.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/prompt.rs -o "$tmp/prompt.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/prompt.wasm" | tr -d '\n')" > src/shared/prompt-wasm.json
shasum -a 256 rust/build.sh rust/prompt.rs rust/index.rs rust/exposure.rs rust/groups.rs rust/proposal.rs rust/balance.rs rust/findings.rs rust/words.rs rust/shape.rs rust/fit.rs rust/ranges.rs rust/moves.rs rust/layout.rs src/shared/prompt-wasm.json > rust/prompt.sha256
