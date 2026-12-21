# Atelier Linear tools

Local commands for importing assigned issues, creating a work-linked issue and
mirroring task progress back to Linear. The commands use the daemon's `/call`
interface and run from the installed extension directory, outside the Atelier
source checkout. [Command and data guide](GUIDE.md)

## Installation

The package is a standard Atelier extension without runtime code: the daemon
admits it and the commands ship inside it. Use Node.js 18.19 or later.

```sh
npm run extensions -- install /absolute/path/to/atelier-linear-tools
```

Restart the daemon and check that `/health.extensions` lists the package. Run
the commands from the daemon's data directory (`ATELIER_DATA`, on macOS by
default `~/Library/Application Support/atelier`):

```sh
node "$ATELIER_DATA/extensions/atelier-linear-tools/linear-import.mjs" --help
```

The same directory holds `linear-create.mjs` and `linear-writeback.mjs`. The
`bin` entries remain for an npm prefix install.

## PR review comments

Writeback moves a linked issue to In Review and posts a comment when a finished
stage declares the active task's own PR or a companion PR. A link in the report
text alone leaves the issue in progress. See the [report example](GUIDE.md#pr-review-comments).

From the `atelier-extensions` source root, run the writeback tests with fixtures
and simulated HTTP responses. They need no Linear key or running daemon.

```sh
node --test packages/atelier-linear-tools/test/writeback-*.test.mjs packages/atelier-linear-tools/test/cli.test.mjs
```

For the separate integration suites, set `ATELIER_CORE_ROOT` to the absolute
path of an Atelier checkout with dependencies installed. Run its copy of Vitest
from the same extensions source root.

```sh
"$ATELIER_CORE_ROOT/node_modules/.bin/vitest" run --config packages/atelier-linear-tools/vitest.config.mjs
```

## Configuration

Keep the original `ATELIER_DATA` location. Import and creation read the existing
`linear` block in `identity.json` (rules in Atelier's `docs/identity.md`;
`lib/identity.mjs` applies the same ones). Other blocks in that file are
independent. Flags take precedence for the values they specify.

```json
{
  "linear": { "email": "sam@example.com", "workspace": "acme", "team": "Core", "product": "Acme" }
}
```

Supply `LINEAR_API_KEY` from the scheduler's environment for live Linear
operations. Set `ATELIER_TOKEN` if the daemon requires bearer authentication.
The import and writeback flags and `ATELIER_URL` continue to select the daemon.
Create supports `ATELIER_DAEMON_URL` and `ATELIER_URL`.

Import skips the whole inventory while `<dataDir>/linear-import-policy.json`
holds `{"pauseInventory": true}`. Point `--policy <file>` at another file to
keep a switch stored elsewhere.

## Move an existing scheduled job

Keep the original command flags, data directory, import attempt directory,
trace location, `--since` value and `--state` journal. Install the package
beside the current job and run its existing import or writeback parameters with
`--dry-run` first. Then change the paths in the original scheduler to the
installed `.mjs` files. Keep a single writer for the same run and journal.

Import can resume from existing `external_links` and its attempt files. Create
reuses the same request file and `requestKey` after an interrupted publication.
Writeback uses the original `linear-writeback-state.json` unless `--state` was
supplied, and reads back an uncertain comment using the stored UUID and body.
