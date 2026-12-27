#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 rust/calibration.rs -o "$tmp/fixtures"
"$tmp/fixtures" > src/calibration.json
rustc --edition 2021 --test rust/scorer.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/scorer.rs -o "$tmp/scorer.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/scorer.wasm" | tr -d '\n')" > src/scorer-wasm.json
shasum -a 256 rust/build.sh rust/scorer.rs rust/bundles.rs rust/run_scope.rs rust/sections.rs rust/exits.rs rust/places.rs rust/queue.rs rust/ratings.rs rust/retention.rs rust/schedule.rs rust/sentences.rs rust/terms.rs rust/calibration.rs src/calibration.json src/scorer-wasm.json > rust/scorer.sha256
