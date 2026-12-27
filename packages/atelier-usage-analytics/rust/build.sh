#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo test --locked --manifest-path rust/Cargo.toml
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
cargo run --quiet --locked --bin report_plan --manifest-path rust/Cargo.toml > "$tmp/report-plan.json"
mv "$tmp/report-plan.json" src/report-plan.json
# Compiler diagnostics in dependencies can embed absolute paths in the shipped Wasm.
flags=${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS:-}
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="$flags --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo"
cargo build --lib --locked --release --target wasm32-unknown-unknown --manifest-path rust/Cargo.toml
printf '{"wasm":"%s"}\n' "$(base64 < rust/target/wasm32-unknown-unknown/release/usage_analytics.wasm | tr -d '\n')" > src/policy-wasm.json
shasum -a 256 rust/Cargo.toml rust/Cargo.lock rust/src/*.rs rust/src/bin/*.rs rust/sql/*.sql rust/build.sh src/report-plan.json src/policy-wasm.json > rust/policy.sha256
