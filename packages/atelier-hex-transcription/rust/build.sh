#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
export LEXICON="$tmp/lexicon.bin"
node rust/pack.mjs "$LEXICON"
rustc --edition 2021 --test rust/dictation.rs -o "$tmp/tests"
"$tmp/tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/dictation.rs -o "$tmp/dictation.wasm"
node -e "const fs=require('node:fs');fs.writeFileSync('src/dictation-wasm.json',JSON.stringify(require('node:zlib').gzipSync(fs.readFileSync(process.argv[1]),{level:9}).toString('base64'))+'\\n')" "$tmp/dictation.wasm"
rustc --edition 2021 --test rust/wav.rs -o "$tmp/wav-tests"
"$tmp/wav-tests"
rustc --edition 2021 --crate-type cdylib --target wasm32-unknown-unknown -C opt-level=s -C strip=symbols -C panic=abort -C link-arg=-zstack-size=65536 rust/wav.rs -o "$tmp/wav.wasm"
printf '"%s"\n' "$(base64 < "$tmp/wav.wasm" | tr -d '\n')" > src/wav-wasm.json
shasum -a 256 rust/build.sh rust/pack.mjs rust/dictation.rs src/dictation-wasm.json rust/wav.rs src/wav-wasm.json > rust/dictation.sha256
