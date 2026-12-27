#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test receipts.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 receipts.rs -o "$tmp/policy"
"$tmp/policy" > receipts.json
shasum -a 256 receipts.rs build-receipts.sh receipts.json > receipts.sha256
