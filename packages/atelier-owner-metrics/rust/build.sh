#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/metrics.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/metrics.rs -o "$tmp/metrics.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/metrics.wasm" | tr -d '\n')" > src/metrics-wasm.json
shasum -a 256 rust/build.sh rust/metrics.rs rust/attribution.rs rust/board.rs rust/engagement.rs rust/ledger.rs rust/points.rs rust/mood.rs rust/counters.rs src/metrics-wasm.json > rust/metrics.sha256
