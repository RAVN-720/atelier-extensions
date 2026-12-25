#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test policy.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 policy.rs -o "$tmp/policy"
"$tmp/policy" > transitions.json
shasum -a 256 policy.rs build.sh transitions.json > policy.sha256
