# Atelier GitHub PR status

A GitHub pull request, Preview and review event reader for Atelier extension
API 1.9.0. The package registers the `github` pull request status provider and
the `github-pr-events` feature. Atelier supplies
the GraphQL transport, commit status matcher, and rate limit callback.

The driver reads up to 20 pull requests per GraphQL request with at most four
queries in progress. It reports an independent result per URL and only
associates Preview environments with the requested PR's exact current head.
Atelier owns authentication, scheduling, quota policy, task data and caches.

Run the offline protocol tests with `npm test`. Build a local archive with
`npm pack --offline`.

Extract the archive into `<dataDir>/extensions/atelier-github-pr/` on the
daemon host, owned by the daemon user and protected from group or world writes.
Add `atelier-github-pr` to `enabled` in `<dataDir>/extensions.json` and restart
the daemon. Removing it leaves previously observed status and previews cached.

The package reads GitHub Preview deployments and any matching commit status
contexts. A commit contributes previews only when its `oid` matches the PR's
`headRefOid`. Production environments are ignored. The newest deployment for
each environment wins. Ready environments use the deployment URL, and failures
prefer the commit status log URL. HTTP and HTTPS URLs must omit credentials.

Version 1.1 owns native CLI failure classification as well as GraphQL decoding.
The host forwards native failures only to this backend provider; the provider returns
fixed badge error codes without stderr. Core retains shared polling admission, concurrent
request dedupe, credential selection and previous-ready cache projection.

Version 1.2 adds the `github-pr-events` feature (contract version 1) behind
Atelier's `wait-external` stage wait. `readEvents({url, cursor, readGraphql,
onRateLimit})` reads one pull request and returns the reviews, issue comments,
review comments (file, line, thread, reply target), merge and close after the
cursor, oldest first, with `byViewer` marking events the reading identity wrote
and `waitingOn` listing pending reviewers. The cursor is JSON `{at, ids}`: the
newest publish time seen and the event ids at that instant. Review comments use
`publishedAt`, so comments drafted before a review was submitted are not
skipped. Reviews that only wrap inline comments are left out. It reads the
latest 100 reviews and comments and the first 100 threads with their latest 50
comments each. Atelier owns credentials, polling, budget and the stored cursor.

Version 1.3 adds the `github-commit-status` deployment verifier. It proves a
merged version is deployed when a CI job reports a GitHub commit status context
as `success`, using only the `gh` command Atelier passes in. All targets on one repository
and branch share one GraphQL request, and `compare` results are kept in the
probe cache, so a probe stays within 14 requests and the next probe continues
where it stopped. Declare it in the Review's
`deploymentTargets`:

```json
{"provider": "github-commit-status", "label": "staging",
 "identity": {"statusContext": "ci/circleci: apply-staging-all"}}
```

`statusContext` is the exact status name. Without `releaseCommit`, the status
must be on the merged commit, or on one of the newest 20 commits of the branch
the PR merged into that contains it (GitHub compare reports `ahead` or `identical`). With
`"repository": "owner/name", "releaseCommit": "contains-merged-sha"`, the status
is read on that other repository's default branch instead: on a commit whose
message contains the full merged SHA, or on a later commit of the release line
that reports this `statusContext` and bumps a newer version containing it. A missing, pending or
not-yet-approved status keeps the target pending; `failure` or `error` on the
newest commit that contains the merge and reports the context fails verification with the job and its link. Only the
`statusContext`, `repository` and `releaseCommit` keys are accepted; `context`
is reserved by Atelier for provider identities.
