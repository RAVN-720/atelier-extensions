# Atelier Linear badges and comment watches

Reads the workflow states of linked Linear issues and supplies the status
shown on Atelier task badges. The `watch-linear` feature reads replies for
Atelier watches. Requires Atelier Extension API 1.21.0.

## Watch a reply

Register a watch with `provider` set to `linear`. Set `target` to `ENG-42`
for all comments on an issue, or to
`ENG-42.ac100000-2222-4333-8444-000000000001` for a root comment and
its replies. Use the root comment UUID after the dot. Set `participant`
to the exact Linear display name of the person mentioned. The account
making the request and comments from integrations are excluded.

The daemon supplies the current project's `LINEAR_API_KEY` for each poll.
To select a named credential, set `LINEAR_API_KEY_NAME` to `LINEAR_TOKEN`
or a name ending in `_LINEAR_TOKEN`. A directly configured key takes
precedence. A host without the scoped watch credential hook denies access.

Each poll checks issue access and reads up to 100 comments in one GraphQL
request with a ten-second timeout. A null cursor starts with the latest
100. If that first page is full, the next scan includes the previous
day of comments to catch delayed replies. To start at a specific time
and exclude earlier comments, pass a JSON string such as
`{"at":1797368400000,"id":""}` with UTC milliseconds and an empty ID.
The watch revisits the same time range to catch replies that appear late,
including replies with identical timestamps. Busy threads take several
polls to scan. Atelier counts each comment ID once per watch, retries
transient failures and disables watches on denied access.

Check the returned author, time and comment link before acting. This
extension makes no changes in Linear. Disable the extension to stop reads.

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
