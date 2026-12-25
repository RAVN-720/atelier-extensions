#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test compile.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=s -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 compile.rs -o "$tmp/compiler.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/compiler.wasm" | tr -d '\n')" > compiler.json
shasum -a 256 compile.rs build.sh compiler.json > compiler.sha256
