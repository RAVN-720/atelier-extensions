#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/wake.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/wake.rs -o "$tmp/wake.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/wake.wasm" | tr -d '\n')" > src/wake-wasm.json
shasum -a 256 rust/build.sh rust/wake.rs rust/bootstrap.rs rust/sweep.rs src/wake-wasm.json > rust/wake.sha256
