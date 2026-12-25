#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/draw.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/draw.rs -o "$tmp/compile"
"$tmp/compile"
shasum -a 256 rust/build.sh rust/draw.rs rust/chores.tsv view/draw.json > rust/draw.sha256
