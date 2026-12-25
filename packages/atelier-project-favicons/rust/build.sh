#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=s -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/policy.rs -o "$tmp/policy.wasm"
mkdir -p dist
sed "s|__WASM__|$(base64 < "$tmp/policy.wasm" | tr -d '\n')|" rust/rules.cjs > dist/rules.js
shasum -a 256 rust/build.sh rust/policy.rs rust/addresses.rs rust/ranking.rs rust/sources.rs rust/rules.cjs dist/rules.js > rust/policy.sha256
