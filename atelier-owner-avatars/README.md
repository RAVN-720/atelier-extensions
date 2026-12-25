# Atelier Owner Avatars

Enable this extension on an Atelier host with Extension SDK 1.17 to generate an avatar, install prepared replacements and accept a user-selected PNG. Atelier reads existing avatar jobs and images regardless of whether the extension is enabled.

Generation uses the existing host Codex runner and built-in subscription image tool, with the approved emblem reference included here. The host decoder checks PNG bytes. A generated or selected image and its job metadata are stored privately under the same UUID in `owner-avatars/` inside the host data directory. Manual selection keeps the host's existing request-ID receipt and validated attachment input.

## Prepared replacements

The package ships none. A host lists its own in its profile (`context.profile()`), contributed by another package under this package's ID:

```json
{ "preparedAvatars": [{ "ownerId": "…", "handle": "release", "expectedAvatarId": "…", "pngBase64": "…" }] }
```

Each sweep reads the profile. An entry installs only while the owner is active, has that handle and still shows `expectedAvatarId` (or no avatar when it is null), so a replacement installs once and never overrides a later choice.

## Build and test

Build with `npm run build`; the package ships `index.cjs` and this README. The regression suites run from the source tree with Atelier's test runner, SQLite and test isolation:

```sh
ATELIER_CORE_ROOT=<core checkout> npx vitest run --config vitest.config.mjs
```

Rust validates prepared avatar encoding and padding in 8192-code-unit blocks while decoding. The host still verifies the PNG and checks the owner and current avatar before installation. Rebuild with Rust 1.100.1 and wasm32-unknown-unknown using `sh rust/build.sh`, then `npm run build`.

The native Rust build extracts the packaged emblem from the approved reference and verifies its pinned digest. Only generation jobs read that file. Prepared replacements and manual uploads never load the emblem.
