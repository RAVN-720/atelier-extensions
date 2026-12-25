# Hex Transcription for Atelier

This package supplies on-device transcription through an existing provisioned
Hex app and pinned local model files. Atelier continues to own mobile audio
validation, the single recorded-audio slot and replayable receipts. The
extension owns the helper process, idle shutdown and inference protocol.

Build with `npm run build` and pack with `npm pack --offline`. Install the
unpacked package through Atelier's extension CLI and restart the daemon.
Keep the existing private `<dataDir>/voice-hex` installation and support files.
The package validates the pinned files before launching the helper.

Whole transcript snapshots use Rust and the s2tw tables from opencc-js 1.4.0.
The build indexes the dictionaries by UTF-16 key and keeps their segmentation,
normalization and Taiwan variant order. See THIRD_PARTY_NOTICES.md for licenses.
Regenerate with `sh rust/build.sh` (Rust 1.100.1, Node 22.24.0 and `wasm32-unknown-unknown`)
before bundling if the converter or dictionary dependency changes.
