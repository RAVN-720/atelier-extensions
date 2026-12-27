#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/policy.rs -o "$tmp/policy.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/policy.wasm" | tr -d '\n')" > src/policy-wasm.json
shasum -a 256 rust/build.sh rust/policy.rs rust/recovery.rs rust/admission.rs rust/circuit.rs src/policy-wasm.json > rust/policy.sha256
