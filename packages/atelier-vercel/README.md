# Atelier Vercel extension

Verifies post-merge deployments and interprets Vercel PR preview statuses. Both
contributions use the existing provider ID `vercel`, including in saved Review
records.

## Build and test

Run these commands in this package with Node.js 22.20 or later and npm. The package has no
runtime dependencies and the tests use synthetic Vercel and GitHub responses.

```sh
npm test
npm run test:pack
npm pack
```

The pack test creates and loads a temporary npm archive, then checks that both
declared contributions register. It leaves the daemon and its install directory
untouched.

The optional integration matrix also exercises mixed-provider publications,
Git branches and Atelier routing output. Run it from a compatible Atelier
checkout that has its development dependencies installed and Extension API
1.2.0. Put the Railway, Render, and TestFlight packages beside this package,
or set `ATELIER_RAILWAY_EXTENSION_ROOT`, `ATELIER_RENDER_EXTENSION_ROOT`, and
`ATELIER_TESTFLIGHT_EXTENSION_ROOT` to their package roots. Tests load all four
packages from a temporary directory.

```sh
ATELIER_CORE_ROOT="$PWD" npx --no-install vitest run \
  --config "/absolute/path/to/atelier-vercel/vitest.config.mjs"
```

## Local installation

Use an Atelier daemon with the manifest-based extension loader and Atelier API
`1.0.0`. Extract the packed files into
`<dataDir>/extensions/atelier-vercel/`, so that directory contains
`package.json`, `index.cjs` and `preview-status.cjs`. The installed files and
directories must belong to the daemon user with no group or world write
permission.

Add `"atelier-vercel"` to the existing `enabled` list in
`<dataDir>/extensions.json` and preserve other entries. If upgrading from a
legacy Vercel extension, replace its enabled ID and any corresponding
`required` IDs. Restart the daemon and check `/health.extensions`. The daemon
uses the manifest to find Vercel and activates the code when a contribution is
first used.

Set the project's existing `VERCEL_TOKEN` through its execution environment
for deployment evidence. Set `VERCEL_TEAM_ID` where preview deployment lookups
need explicit team scope. Keep credentials outside the package.

The PR preview status provider recognizes Vercel commit statuses. It is
independent of post-merge deployment proof and does not use the Vercel token.

## Production deployment evidence

Deploy Watch passes a target when the verifier returns `success`. It checks
again on `pending`, for example if the domain changes during verification.
If a failed merge build has no qualifying later release, Deploy Watch blocks.
After the release goes live, retry deployment verification on the task.

Vercel requires a configured `VERCEL_TOKEN` for a read-only exact deployment
lookup. The commit status supplies its deployment ID; the fresh provider
response must match team, project, GitHub repository, merged SHA and
production target, with a published ready state. Generated hostname prefixes
cannot prove project identity. The verifier reads current Vercel data even
when GitHub statuses are cached. This direct lookup avoids scanning
unrelated same-SHA deployments and shares the existing request/deadline
limits. Even with a pinned status context, the verifier checks the latest
Vercel status for the same team and project across context names. A newer
failure, pending attempt or ambiguous identity blocks an older success.
Statuses for other identified projects are independent.

When a successful status points to a missing deployment (404 or 410), a
target without a custom hostname can use the project's current production
deployment. A successful status for a custom hostname still requires the
original deployment even after a 404 or 410. The current deployment must
pass the same identity and publication checks. Git must prove that its
commit contains the merge. The evidence records both deployment IDs and the
live commit. Permission errors stop verification.

A custom hostname always requires a fresh alias lookup, including when the
target specifies a project identity. The alias must identify the exact
hostname, project and deployment. A legacy URL-only target needs one team
among its candidate statuses.

If the alias has moved, the verifier looks up the project by the alias's
project ID. Its production target must match the alias. If the merge status
succeeded, the original deployment must still be readable and published.
Both deployments must have the same project ID and GitHub repository. Each
deployment's team ID must match the project owner's account ID. The new
deployment must be published to production at a descendant of the merge
commit. The verifier reads the alias again after the Git check and retries
if the binding changed. The evidence preserves the original status and
deployment IDs, the live deployment ID, both commits and the public alias
identifiers.

When Vercel blocks, cancels or fails the merge build, the verifier checks
the current production deployment without relying on the failed build. The
deployment must have `readyState: READY` and `aliasAssigned: true`. If
Vercel reports a ready substate, it must be `PROMOTED`. The project, team
and repository must match, and the live commit must be a later commit on the
default branch that contains the merge. For a saved target without a URL,
the verifier checks the project's production deployment ID again after the
Git checks. The evidence keeps the failed status ID and records the commit
now in production.

## Merged target branch previews

For external Vercel targets, a non-default PR base selects preview verification.
Team scope comes from an explicit project identity, merge-commit Vercel statuses, or `VERCEL_TEAM_ID` (needed for team targets with no statuses).
The provider project is bound to the declared repository by its GitHub link;
a declared production hostname selects that project, never a preview success.
Deploy Watch queries Vercel by project, target branch and exact merge SHA,
then validates the newest matching deployment's immutable ID, team, project,
repository, branch, SHA and preview environment. Source-branch builds and old
merge versions cannot satisfy it. Queued/building deployments wait; failed or
canceled builds escalate. Success records the generated preview URL.

An empty deployment list is not a disabled preview. Only `git.deploymentEnabled`
in the exact merge version's project-root `vercel.json` can currently prove
that auto-deployment is disabled. Boolean false and minimatch branch rules are
supported; any matching true rule enables deployment. Alternate `vercel.ts` or
`vercel.toml` configurations remain unconfirmed, as do ignored-build scripts.
Missing credentials, API errors, absent projects and unknown settings never
become skips. See [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration)
and [deployment API](https://vercel.com/docs/rest-api/deployments/list-deployments).

A disabled preview has `status: skipped`, a `previewDisabled` receipt containing
its project, branch, exact SHA, config path and rule, and coverage disposition
`preview_disabled`. It has no successful deployment or test URL. All-skipped
publications use `merged_no_deployment`; mixed publications retain their verified
deployments and skip receipts. Both preserve required UAT. Routing and shadow
activation validate the same receipts. Legacy default-branch receipts remain
valid; every new probe refreshes provider evidence. Other providers still require
their existing authoritative deployment evidence and never inherit a Vercel skip.
