#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/panel.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/panel.rs -o "$tmp/compile"
"$tmp/compile"
shasum -a 256 rust/panel.sh rust/panel.rs view/panel.json > rust/panel.sha256
