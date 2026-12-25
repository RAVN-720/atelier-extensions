#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/status.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/status.rs -o "$tmp/compiler"
"$tmp/compiler" > view/status.json
shasum -a 256 rust/build.sh rust/status.rs view/status.json > rust/status.sha256
