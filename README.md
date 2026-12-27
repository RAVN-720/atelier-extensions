# Atelier extensions

Source for Atelier extension packages. After a merge to `main`, the `dist` GitHub Actions workflow runs on a dedicated
Mac mini runner, builds and checks the packages, then appends changed output to the `dist` branch. An Atelier daemon
adds this repository as a Git extension source on `dist` and installs packages from it.

`main` holds sources; `dist` holds only what the daemon installs. Never edit `dist` by hand.

## Layout

```
packages/<id>/            one extension package per folder; the folder name is the package name
vendor/                   the Atelier extension SDK tarball packages build against
tools/stage-dist.mjs      builds out/: npm pack files per package; extension.json and the files it names
tools/verify-dist.mjs     checks out/ against the daemon's install rules
tools/content-sha.mjs     the content hash the daemon records for installed packages
tools/workspaces.mjs      runs an npm script in every package that defines it
tools/test/               tests for the tools (node --test)
```

`dist` layout:

```
index.json                {"extensions": ["<id>", ...]}, sorted; SDK and managed packages alike
<id>/package.json         SDK package: normalized name, displayName, version, description, type, main, engines, category, contributes
<id>/extension.json       managed package: the manifest, byte for byte (no package.json is shipped)
<id>/...                  the files `npm pack` lists for the package, plus, for a managed package, every file its manifest names; mode 0644
```

## Add a package

1. Create `packages/<id>/`. `<id>` is lowercase letters, digits and dashes, and equals `name` in its `package.json`.
2. Write an SDK `package.json`: `name`, `version` (`x.y.z`), `engines.atelier` (the minimum SDK version), `main`
   (a relative `.cjs` file) when the package runs code, and `contributes`. See the SDK contract in the Atelier core
   repository, `docs/extensions.md`.
3. Set `files` to the runtime files only: the entry, built view assets and `README.md`. Sources, tests and configs stay out.
4. For SDK types, add `"@atelier/extension-sdk": "file:../../vendor/atelier-extension-sdk-<version>.tgz"` to
   `devDependencies`. Type-only imports do not ship the SDK.
5. Add `build` and `test` scripts. `test` passes without an Atelier core checkout; suites that load core modules or fixtures
   are `test:integration` (or `test:view`) and the dist publisher does not run them. `test` may also run such a suite when `ATELIER_CHECKOUT`
   is set, as `atelier-review-canvas` does with its view suite. Bundle every npm dependency into the shipped files:
   shipped code may load only `node:` builtins (`require("node:fs")`, not `require("fs")`) and files inside its own package.
6. From the repository root:

   ```sh
   npm install --legacy-peer-deps   # npm 10.9 crashes resolving peers in this workspace without it; npm ci works from the lockfile
   npm run build
   npm run test:affected
   npm run stage
   npm run scan        # Run the dist forbidden-term check on the Mac mini after staging.
   npm run verify
   ```

   `npm run verify -- --dist <checkout of dist>` also checks version immutability against the published branch.

Package rules (the daemon refuses anything else): at most 500 files, 5 MiB per file and 20 MiB per package; no symlinks;
no hidden or dot path segments, `:`, backslashes or names that differ only by case or Unicode normalization; view scripts
up to 2 MiB and styles up to 256 KiB. Executable bits are dropped when staging, so a `bin/*.mjs` runs as `node bin/x.mjs`.

### Managed `extension.json` packages

A package folder with an `extension.json` is a managed package (core `docs/extensions.md`, "Source and manifest foundations"):
`id` equals the folder name, `engine.api` is 2, code ships only with `server: { "api": 1, "main": "index.cjs" }` and a nonempty
`permissions` list. A `package.json` next to it is workspace metadata only (`private`, `version`, `files`, scripts) and must not
declare `engines.atelier`. Staging ships `extension.json`, the `npm pack` files and every file the manifest names (server entry,
readme, changelog, emblem, workflows and each skill's folder); `extension.json` is limited to 64 KiB.

### Profiles

An SDK package may hand per-host data to another package with `contributes.profiles`: `{ "<target id>": "profiles/<file>.json" }`.
Each file must ship and hold a JSON object; such a package needs no `main`.

## Versions

- Any change to a package's shipped files needs a higher `version`. This includes build output that changes because a
  source, a dependency or the bundler changed.
- A version that is already on `dist` cannot be published again with other bytes; the dist publisher fails and publishes nothing.
- Versions never go down. To undo a release, publish the old content under a new, higher version.
- Changes to sources, tests or tooling that leave the shipped bytes identical need no bump.

## SDK tarball

`vendor/` holds exactly one `atelier-extension-sdk-<version>.tgz`. `verify` reads that version as the newest SDK a
package may require in `engines.atelier`. A daemon still needs an SDK at least as new as each package's `engines.atelier`.

To refresh it, in a checkout of the Atelier core repository:

```sh
npm pack ./packages/extension-sdk
```

Replace the tarball in `vendor/` with the new one, update the `file:` specs in `packages/*/package.json`, run
`npm install --legacy-peer-deps`, and commit the tarball and `package-lock.json` together.

## How Atelier installs from this repository

The daemon reads `dist` as a Git source. For the one-time host setup (backup, adoption and automatic code updates),
follow the source trust and adoption steps in the core repository's `docs/extensions.md`. Keep the legacy local
publisher disabled: `setup-dist-source` also enables that publisher, so do not run that combined setup command for
this repository. Installation and trust remain separate from CI publication. The underlying source calls are:

```sh
npm run -s call -- extensions.addSource '{"id":"<source>","kind":"git","url":"https://github.com/<owner>/<repo>.git","branch":"dist","auth":"gh"}'
npm run -s call -- extensions.refresh '{"sourceId":"<source>"}'
npm run -s call -- extensions.trustSource '{"id":"<source>"}'
```

- `branch` is always `dist`.
- `auth: "gh"` uses the GitHub CLI login of the user running the daemon (`gh auth status`); that account needs read
  access when the repository is private.
- The daemon checks each folder's content hash against `tools/content-sha.mjs`'s algorithm and records it in its install
  receipt. `dist` is append-only: a rewritten history reads as `not_ancestor` and offers no updates until a person
  selects a version again.
- Installing, trusting and code auto-update are described in the core repository, `docs/extensions.md`,
  "Git distribution of SDK packages".

## Reviews

Only `.github/workflows/dist.yml` writes `dist`. Review opens and merges source PRs into `main`.
For PR checks, install from the lockfile with `npm ci` and run `npm run scan` after staging and before merging
to locate hits locally, since the workflow deliberately reports a generic failure.
The workflow runs `npm ci`, build, test, stage, the host-side forbidden-term check, and `verify-dist` before a non-force
push. Identical staged output produces no commit. See [Mac mini CI](docs/mac-mini-ci.md) for runner setup, ownership,
recovery and release evidence.

## View controls

Import `SelectField` from `view-ui/SelectField.tsx` for a single choice. Supply a visible
`label` or an `aria-label`, a string `value`, `options` with stable values and labels, and
`onChange(value)`. The component bundles its CSS and uses Atelier theme tokens in the
sandbox. Keep layout in the view. Use `placement="top start"` near the bottom of a panel.
When changing shared controls, rebuild and bump each package whose shipped bytes change.
