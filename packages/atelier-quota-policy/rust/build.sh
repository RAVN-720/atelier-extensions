#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
rustc --edition 2021 rust/sprint.rs -o "$build/settings"
"$build/settings" > src/shared/settings.json
rustc --edition 2021 --test rust/pace.rs -o "$build/tests"
"$build/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=16384 rust/pace.rs -o "$build/pace.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$build/pace.wasm" | tr -d '\n')" > src/pace-wasm.json
shasum -a 256 rust/pace.rs rust/sprint.rs src/shared/settings.json rust/observations.rs rust/history.rs rust/queries.rs rust/report.rs rust/build.sh src/pace-wasm.json > rust/pace.sha256
