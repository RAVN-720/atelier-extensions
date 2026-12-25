#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/routing.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/routing.rs -o "$tmp/routing.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/routing.wasm" | tr -d '\n')" > src/routing-wasm.json
shasum -a 256 rust/build.sh rust/routing.rs src/routing-wasm.json > rust/routing.sha256
