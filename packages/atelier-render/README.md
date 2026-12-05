# Atelier Render extension

Verifies Render production services during Review and Deploy Watch. The
provider ID stays `render` for existing deployment records. The verifier checks
the tracked repository and default branch, handles service and cron IDs, and
confirms live versions while paging through deployment history.

Use `npm test` for standalone tests and `npm pack` for the install archive.
Extract it into `<dataDir>/extensions/atelier-render/` on an Atelier daemon
providing Extension API 1.1.0 or newer within the same major. Add
`atelier-render` to the `enabled` array in the local `extensions.json` and
restart. Give the project its existing `RENDER_API_KEY` through the execution
environment. Keep the token separate from the package.

The optional integration suite exercises the full validation and lifecycle
from a compatible Atelier checkout:

```sh
ATELIER_CORE_ROOT="$PWD" npm test -- --run --config "$HOME/.codex/local-extensions/atelier-render/vitest.config.mjs" render
```
