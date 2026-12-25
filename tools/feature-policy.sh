#!/bin/sh
# Run in a package directory. Only the module bytes are embedded by esbuild.
set -eu
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/policy.rs -o "$tmp/policy.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/policy.wasm" | tr -d '\n')" > rust/policy.json
shasum -a 256 ../../tools/feature-policy.sh rust/policy.rs rust/policy.json > rust/policy.sha256
