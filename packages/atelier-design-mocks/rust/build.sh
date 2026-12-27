#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/budget.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/budget.rs -o "$tmp/limits"
"$tmp/limits" > view/limits.json
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/budget.rs -o "$tmp/budget.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/budget.wasm" | tr -d '\n')" > src/budget-wasm.json
shasum -a 256 rust/build.sh ../../tools/image-base64.rs rust/budget.rs src/budget-wasm.json view/limits.json > rust/budget.sha256
