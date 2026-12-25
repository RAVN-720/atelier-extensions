#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/archive.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/archive.rs -o "$tmp/archive.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/archive.wasm" | tr -d '\n')" > src/archive-wasm.json
shasum -a 256 rust/build.sh rust/archive.rs src/archive-wasm.json > rust/archive.sha256
