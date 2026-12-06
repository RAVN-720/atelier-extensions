# Atelier GitHub publication

A GitHub pull request and commit comparison reader for Atelier extension API
1.14.0. The package registers the `github` repository publication provider.
Atelier supplies the scoped native GitHub transport and owns credentials,
request budgets, and release decisions.

`readPullRequest` maps the requested fields to `gh pr view` in caller order.
It returns a valid PR state and any selected optional values present in the
response. The caller owns the policy for matching the reported URL, head,
merge commit, and base branch to the release under review.

`compareCommits` accepts `owner/repo` or `github.com/owner/repo`, a 7–40 digit
reviewed commit SHA, and a full live head SHA. It returns GitHub's comparison
state and ahead count. Transport errors propagate unchanged and malformed
provider responses produce fixed diagnostics.

Run the mock-only tests with `npm test`. Build a local archive with
`npm pack --offline`.

Extract the archive into `<dataDir>/extensions/atelier-github-publication/`
on the daemon host. The daemon user must own the directory and files, with no
group or world write access. Add `atelier-github-publication` to the enabled
extensions in `<dataDir>/extensions.json` and restart the daemon.

PR checkpoints that need remote evidence wait for this provider. Previously
recorded reviews and deployment waits retain their original IDs. Git-only
checkpoints can run without this package.

Version 1.1 moves repository evidence URL construction, pagination/cursor continuation,
first-page invalidation and CLI error classification from core. Host-owned cursors retain
the same path keys and {items,nextPage,complete,head} shape, so old waits resume.
Missing/older evidence reader packages leave waits pending without a built-in probe.
Core owns request limits, cancellation, chosen checkout/credentials and validation of receipts.
Provider tests include migrated interrupted pagination/head-change cases; no tests were executed
for the migration. The archive includes the test source.
