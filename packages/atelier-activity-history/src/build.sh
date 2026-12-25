#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test src/policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=16384 src/policy.rs -o "$tmp/policy.wasm"
rustc --edition 2021 src/policy.rs -o "$tmp/adapter"
base64 < "$tmp/policy.wasm" | tr -d '\n' | "$tmp/adapter" > "$tmp/index.cjs"
mkdir -p dist
cp "$tmp/index.cjs" dist/index.cjs
shasum -a 256 src/policy.rs src/build.sh dist/index.cjs > src/policy.sha256
