# Hex Transcription for Atelier

This package supplies on-device transcription through an existing provisioned
Hex app and pinned local model files. Atelier continues to own mobile audio
validation, the single recorded-audio slot and replayable receipts. The
extension owns the helper process, idle shutdown and inference protocol.

Build with `npm run build` and pack with `npm pack --offline`. Install the
unpacked package through Atelier's extension CLI and restart the daemon.
Keep the existing private `<dataDir>/voice-hex` installation and support files.
The package validates the pinned files before launching the helper.
