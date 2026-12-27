#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
rustc --edition 2021 --test rust/timebox.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=z -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/timebox.rs -o "$tmp/timebox.wasm"
printf '{"wasm":"%s"}\n' "$(base64 < "$tmp/timebox.wasm" | tr -d '\n')" > src/shared/timebox-wasm.json
shasum -a 256 rust/countdown.rs rust/build.sh rust/timebox.rs rust/calendar.rs rust/schema.rs rust/procedures.rs rust/edit.rs rust/guess.rs rust/repeat.rs rust/replan.rs rust/report.rs rust/triage.rs src/shared/timebox-wasm.json > rust/timebox.sha256
