#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/fields.rs -o "$tmp/field-tests"
"$tmp/field-tests"
rustc --edition 2021 rust/fields.rs -o "$tmp/fields"
"$tmp/fields" > view/fields.json
rustc --edition 2021 --test rust/roster.rs -o "$tmp/roster-tests"
"$tmp/roster-tests"
rustc --edition 2021 rust/roster.rs -o "$tmp/roster"
"$tmp/roster" > view/roster.json
rustc --edition 2021 --test rust/queue.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/queue.rs -o "$tmp/queue.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/queue.wasm" | tr -d '\n')" > src/queue-wasm.json
shasum -a 256 rust/build.sh ../../tools/image-base64.rs rust/queue.rs rust/mentions.rs rust/pages.rs rust/order.rs rust/materialize.rs rust/attachments.rs src/queue-wasm.json rust/roster.rs view/roster.json rust/fields.rs view/fields.json > rust/queue.sha256
