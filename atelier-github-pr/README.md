# Atelier GitHub PR status

A GitHub pull request and Preview reader for Atelier extension API 1.7.0. The
package registers the `github` pull request status provider. Atelier supplies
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
