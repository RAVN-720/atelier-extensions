#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/evidence.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/evidence.rs -o "$tmp/evidence.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/evidence.wasm" | tr -d '\n')" > src/evidence-wasm.json
shasum -a 256 rust/build.sh ../../tools/incident-index.rs rust/evidence.rs rust/admission.rs src/evidence-wasm.json > rust/evidence.sha256
