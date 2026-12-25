#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo test --locked --manifest-path rust/Cargo.toml
cargo build --locked --release --target wasm32-unknown-unknown --manifest-path rust/Cargo.toml
printf '{"wasm":"%s"}\n' "$(base64 < rust/target/wasm32-unknown-unknown/release/workflow_growth.wasm | tr -d '\n')" > src/policy-wasm.json
shasum -a 256 rust/Cargo.toml rust/Cargo.lock rust/src/lib.rs rust/build.sh src/policy-wasm.json > rust/policy.sha256
