#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/alignment.rs -o "$tmp/test"
"$tmp/test"
rustc --edition 2021 rust/alignment.rs -o "$tmp/generate"
"$tmp/generate" > view/alignment.json
shasum -a 256 rust/alignment.sh rust/alignment.rs view/alignment.json > rust/alignment.sha256
