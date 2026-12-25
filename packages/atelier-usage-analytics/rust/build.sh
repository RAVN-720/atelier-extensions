#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo test --locked --manifest-path rust/Cargo.toml
# Compiler diagnostics in dependencies can embed absolute paths in the shipped Wasm.
flags=${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS:-}
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="$flags --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo"
cargo build --locked --release --target wasm32-unknown-unknown --manifest-path rust/Cargo.toml
printf '{"wasm":"%s"}\n' "$(base64 < rust/target/wasm32-unknown-unknown/release/usage_analytics.wasm | tr -d '\n')" > src/policy-wasm.json
shasum -a 256 rust/Cargo.toml rust/Cargo.lock rust/src/*.rs rust/build.sh src/policy-wasm.json > rust/policy.sha256
