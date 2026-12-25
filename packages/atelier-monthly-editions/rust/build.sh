#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/catalog.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/catalog.rs -o "$tmp/catalog"
"$tmp/catalog"
shasum -a 256 rust/build.sh rust/catalog.rs rust/year.rs src/editions.json view/months.json > rust/catalog.sha256
