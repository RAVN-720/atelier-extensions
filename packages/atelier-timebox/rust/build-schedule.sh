#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/schedule.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 rust/schedule.rs -o "$tmp/schedule"
"$tmp/schedule" > src/shared/schedule.json
shasum -a 256 rust/countdown.rs rust/build-schedule.sh rust/schedule.rs src/shared/schedule.json > rust/schedule.sha256
