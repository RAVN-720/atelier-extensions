#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/choices.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/choices.rs -o "$tmp/choices.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/choices.wasm" | tr -d '\n')" > src/choices-wasm.json
shasum -a 256 rust/build.sh rust/choices.rs src/choices-wasm.json > rust/choices.sha256
