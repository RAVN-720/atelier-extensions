#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=s -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/policy.rs -o "$tmp/policy.wasm"
printf '"%s"\n' "$(base64 < "$tmp/policy.wasm" | tr -d '\n')" > src/verdict-wasm.json
shasum -a 256 rust/build.sh rust/policy.rs rust/rates.rs rust/requests.rs src/verdict-wasm.json > rust/verdict.sha256
