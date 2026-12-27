#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
cargo run --quiet --locked --manifest-path rust/Cargo.toml > src/discovery-plan.json
rustc --edition 2021 --test rust/judge.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/judge.rs -o "$tmp/judge.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/judge.wasm" | tr -d '\n')" > src/judge-wasm.json
shasum -a 256 rust/build.sh ../../tools/incident-index.rs rust/Cargo.toml rust/Cargo.lock rust/plan.rs rust/budget.rs rust/questions.json rust/discovery.sql src/discovery-plan.json rust/judge.rs rust/events.rs rust/scan.rs rust/scope.rs rust/chat.rs src/judge-wasm.json > rust/judge.sha256
