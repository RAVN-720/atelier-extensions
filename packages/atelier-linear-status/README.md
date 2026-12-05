# Atelier Linear badge status extension

Reads the workflow states of linked Linear issues and supplies the status
shown on Atelier task badges. Requires Atelier Extension API 1.4.0.

## Build and test

Run with Node.js 22 or later and npm.

```sh
npm test
npm run test:pack
npm pack
```

Tests use synthetic credentials and GraphQL responses. The pack test
activates a temporary unpacked npm archive without an Atelier checkout.

## Local installation

Extract the archive into `<dataDir>/extensions/atelier-linear-status/` on the
daemon host. Make the daemon user the owner of the directory and its files
with no group or world write access. Add `"atelier-linear-status"` to the
enabled list in `<dataDir>/extensions.json`. Restart the daemon and check
`/health.extensions`.

Configure the Linear key through the daemon's project or host environment.
The host exposes the resolved key for each project to the provider. Use the
existing persisted Linear issue UUID. The provider reads up to 50 issues per
GraphQL query and groups issues by resolved key. Its results contain badge
states or stable error codes. Atelier keeps the polling schedule, cached
badge state, and task notifications.

## Badge states

The original Linear workflow state name is the badge label.

| Linear state type | Badge state |
|---|---|
| `triage`, `backlog` | `backlog` |
| `unstarted` | `todo` |
| `started` | `in_progress`, or `in_review` when the name contains “review” |
| `completed` | `done` |
| `canceled` | `canceled`, or `duplicate` when the name contains “duplicate” |
