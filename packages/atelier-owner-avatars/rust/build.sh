#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/limits.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/limits.rs -o "$tmp/limits.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/limits.wasm" | tr -d '\n')" > src/limits-wasm.json
rustc --edition 2021 rust/reference.rs -o "$tmp/reference"
node -p 'require("./src/emblem-reference.json").pngBase64' >"$tmp/source"
"$tmp/reference" "$tmp/emblem.png" <"$tmp/source"
echo "e0b6a6d31e38384b76bd883d9f42857f5e3a3632af6b7fad11922c5905864422  $tmp/emblem.png" | shasum -a 256 -c -
cp "$tmp/emblem.png" emblem.png
shasum -a 256 src/emblem-reference.json emblem.png rust/reference.rs rust/build.sh rust/limits.rs src/limits-wasm.json > rust/limits.sha256
