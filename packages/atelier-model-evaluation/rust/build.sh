#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo test --locked --manifest-path rust/Cargo.toml
flags=${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS:-}
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="$flags --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo -C link-arg=-zstack-size=262144"
cargo build --locked --release --target wasm32-unknown-unknown --manifest-path rust/Cargo.toml
printf '{"wasm":"%s"}\n' "$(base64 < rust/target/wasm32-unknown-unknown/release/model_evaluation.wasm | tr -d '\n')" > src/evaluation-wasm.json
shasum -a 256 rust/build.sh rust/Cargo.toml rust/Cargo.lock rust/*.rs rust/presets.json src/evaluation-wasm.json > rust/evaluation.sha256
