# atelier-website-login

Optional website sign-in orchestration. Registers the `website-login` feature and retains the existing host `website.login` / `website.loginStatus` procedure contracts. Install alongside a compatible Atelier host; preview-origin verification still belongs to the independently registered project/provider package.

## Secret-free host contract

`run(session: WebsiteLoginSession): Promise<void>` receives only three request-scoped operations:

- `prepare(): Promise<void>`: the host opens the authorized profile, pins native process + tab identity, checks native permission, and navigates to the already validated origin.
- `inspect(): Promise<{ state: 'ready' | 'signed-in' | 'wrong-origin' | 'waiting' }>`: bounded same-origin form readiness; no page text or credential is exposed.
- `submit(): Promise<void>`: the host rechecks the saved credential revision, identity and revocation, validates the pinned same-origin form, and injects secrets through private stdin only.

The package owns sequencing, the 30 attempts / 200 ms wait policy and timeout / already-signed-in outcomes. Outcomes returned to callers come from the host's actual browser observations, never a provider assertion. Retained capabilities expire when the call ends; overlapping operations and repeat submission fail closed.

## Host-owned native security boundary

`website-login-browser.ts` retains native Chrome PID/start-time checks, profile email-to-directory verification, unique marker-tab binding, AppleEvent permission checks and credential-bearing JS. These are authority and secret-injection primitives, not optional login policy: allowing a provider to choose a tab, issue arbitrary JS, or receive credentials would weaken the existing authorization. `scripts/chrome-native.js` remains the shared native host transport. This package has no browser/process/file access.

`website-credentials.ts` retains SOPS vault ownership, exact origin/profile keys, preview-origin verification, revocation tombstones, identity status, concurrent-login exclusion and secure-form authority. Both source and target revocation and the exact saved credential are rechecked immediately before the secret-bearing native operation. Existing encrypted records need no migration. The purposes are `website` and `test-account`; core still accepts the test-account purpose's earlier name. Missing package disables new sign-in operations but status/list/revoke/save continue; no fallback browser flow runs and no saved data is removed.

## Source and offline delivery

`src/index.ts` bundles to `dist/index.cjs` with esbuild. Package integration sources were moved from core `website-login-browser.flow.test.ts`, retaining native safety coverage while exercising the real optional driver. Core keeps native inventory/profile tests and host authorization tests. Set `ATELIER_CHECKOUT` to a compatible checkout to run the integration suite when separately authorized. No tests, typecheck, browser/native launch or runtime checks were performed for this migration.
