#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
"${HOST_RUSTC:-rustc}" --edition 2021 --test rust/presentation.rs -o "$tmp/presentation-tests"
"$tmp/presentation-tests"
"${HOST_RUSTC:-rustc}" --edition 2021 rust/presentation.rs -o "$tmp/presentation"
"$tmp/presentation"
"${HOST_RUSTC:-rustc}" --edition 2021 rust/work_plan.rs -o "$tmp/work-plan"
"$tmp/work-plan" > src/work-plan.json
rustc --edition 2021 --test rust/metrics.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/metrics.rs -o "$tmp/metrics.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/metrics.wasm" | tr -d '\n')" > src/metrics-wasm.json
shasum -a 256 rust/build.sh rust/metrics.rs rust/kpi.rs rust/presentation.rs src/kpi-keys.json view/kpi-display.json rust/attribution.rs rust/board.rs rust/engagement.rs rust/ledger.rs rust/points.rs rust/work_plan.rs rust/work_points.sql src/work-plan.json rust/mood.rs rust/counters.rs src/metrics-wasm.json > rust/metrics.sha256
