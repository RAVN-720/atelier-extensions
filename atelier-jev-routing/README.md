# Atelier Jev routing

This extension provides TypeSafe System One decisions using `jev-latest`. It
supports the existing Atelier routing, Timebox, prompt scoring and other
Jev callers. Version 1.1 also owns provider routing questions, bounded summaries and two-step selection. The daemon owns explicit project authority, candidate validation and fallback decisions.

Unpack the archive into `<dataDir>/extensions/atelier-jev-routing/` and add
`atelier-jev-routing` to the enabled list in `<dataDir>/extensions.json`. The
package needs Atelier extension API 1.14 or a compatible minor release and
has no runtime npm dependencies.

Automatic routing remains opt-in. `ATELIER_JEV_ROUTING=1` opts in and
`ATELIER_JEV_ROUTING=0` overrides the file. With no environment switch,
`"enabled": true` in `<dataDir>/jev-provider.json` opts in. Calls made explicitly
by a daemon feature continue to use their own admission policy.

The extension reads the existing `TYPESAFE_API_KEY`, `JEV_API_KEY`, and private
`jev-provider.json` settings at use time. The existing person-only settings
procedure saves a new key only after a successful verification and supports
local removal. Enable the extension to verify and save a new key.

`npm test` uses temporary configuration and fake requests. It contacts no
service and uses no daemon credentials.

`src/routing.ts` compiles to `routing.cjs`. Provider routing scenarios moved to
`test/routing.test.ts`; the optional integration config resolves generic core intent
policy and DTO types from ATELIER_CHECKOUT (or ATELIER_CORE_SOURCE), never at runtime. Shared intent rules
remain core-owned because the engine's Codex fallback uses the same definitions.
Run it with `npm run test:integration`.
