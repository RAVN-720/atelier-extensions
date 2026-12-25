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
cp rust/log.cjs dist/matter-log.js
cp rust/store.cjs dist/matter-store.js
cp rust/settings.cjs dist/settings.js
cp rust/service.cjs dist/index.js
shasum -a 256 rust/service.cjs dist/index.js rust/store.rs rust/store.cjs rust/settings.cjs dist/matter-store.js dist/settings.js rust/log.cjs dist/matter-log.js rust/build.sh rust/policy.rs rust/log.rs rust/timeline.rs rust/rules.cjs dist/rules.js > rust/policy.sha256
