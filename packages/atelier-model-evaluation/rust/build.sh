#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/evaluation.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/evaluation.rs -o "$tmp/evaluation.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/evaluation.wasm" | tr -d '\n')" > src/evaluation-wasm.json
shasum -a 256 rust/build.sh rust/evaluation.rs rust/trials.rs src/evaluation-wasm.json > rust/evaluation.sha256
