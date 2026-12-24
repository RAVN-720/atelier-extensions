# Checking outbox delivery

The daemon supplies an approved draft and a JSON request function scoped to the service. The features `github-outbox`, `asana-outbox` and `slack-outbox` expose `contractVersion: 1` and `execute(input)`. The daemon passes `request(path, method = 'GET', body?)`. It resolves paths against `https://api.github.com`, `https://app.asana.com/api/1.0` or `https://slack.com/api`, sends JSON and returns a promise of the parsed response body. A network error, redirect or non-success status rejects the promise. The provider propagates request errors and throws on invalid targets or unexpected IDs.

Pass `{ mode, request, draft, externalId?, since? }` to `execute`. Each draft contains an action, a target URL and the value in the table below. Optional `attachments` are URLs already included in the approved body. The three operations return promises of these values.

- `send` returns `{ id, url }`, both strings.
- `read` requires `externalId` and returns `{ id, url, match }` with a boolean comparison result.
- `find` requires `since` and returns `{ id, url, match: true }` or `null`.

## Send once and verify

The daemon must record the attempt before issuing a write. Store the remote object's `id` and `url` returned by `send` and pass that same ID to `read` as `externalId`. The provider performs the comparison. Only a successful read with `match: true` confirms delivery. A mismatch preserves the receipt and calls for inspection of the remote object.

```js
// Each store belongs to a single approved draft. Only the first caller
// can claim a write. Later callers receive the saved timestamp and receipt.
async function deliver(feature, request, draft, store) {
  const { first, since, receipt } = await store.claimAttempt()
  const sent = receipt ?? await feature.execute({
    mode: first ? 'send' : 'find', request, draft, since
  })
  if (!sent) return store.scheduleLookup()
  await store.saveReceipt(sent)
  const result = await feature.execute({ mode: 'read', request, draft, externalId: sent.id })
  await store.finish(result.match ? 'verified' : 'mismatch')
  return result
}

await deliver(github, githubRequest, {
  action: 'github.reply',
  target: 'https://github.com/code/project/pull/6#discussion_r5',
  body: 'Fixed in the latest commit.'
}, githubStore)
// Example readback for reply 7
// { id: '7', url: 'https://github.com/code/project/pull/6#discussion_r7', match: true }

await deliver(asana, asanaRequest, {
  action: 'asana.comment',
  target: 'https://app.asana.com/1/1/project/2/task/3',
  body: '<body>Ready for review.</body>'
}, asanaStore)
// Example readback for story 7
// { id: '7', url: 'https://app.asana.com/0/0/3/7', match: true }
```

## Recover an interrupted attempt

If the receipt exists, repeat only the read. Otherwise call `feature.execute({ mode: 'find', request, draft, since })` with the original attempt time as an ISO timestamp.

- For comments, the first matching result in service order wins. It must belong to the authenticated author and the target, match the thread and body, and have been created at or after the attempt time rounded down to the second. Multiple identical comments in that interval cannot be distinguished.
- For an update, the provider checks the current value. This confirms the resulting state, without establishing who last edited it.
- For a match, store the returned ID and URL, then read the object by ID. A null result means no matching result was found. A request error or an exhausted search limit (100 pages of 100 comments) leaves the search incomplete. Keep either case unverified and retry the lookup only. Neither permits a second write. The daemon owns retry timing. Inspect the target manually if a missing result persists, or if more than one identical post could match.

## Draft fields

| Action | Operation | Compared value |
| --- | --- | --- |
| github.comment | POST issue comment on verified PR | body |
| github.reply | POST reply to root of selected PR review thread | body |
| github.description | PATCH pull request | body |
| asana.comment | POST task story | body as html_text |
| asana.description | PUT task | body as html_notes |
| asana.complete | PUT task | completed, a boolean |
| asana.assign | PUT task | assignee, a numeric user ID string |
| slack.post | POST chat.postMessage, or chat.scheduleMessage with `sendAt` | body as text (Slack mrkdwn) |

For a PR target, remove the fragment from the review link above. The equivalent legacy task link is `https://app.asana.com/0/2/3`. Use the exact approved HTML for rich text, including the body tags. Reformatting by the service counts as a mismatch. The [provider tests](provider.test.cjs) exercise all seven operations and recovery against simulated API responses.

## Slack posts

`slack.post` targets a channel URL `https://<team>.slack.com/archives/<C…|G…>` or a message permalink, whose thread the post joins (a reply permalink with `?thread_ts=…&cid=…` joins the parent thread). Optional `sendAt` is an ISO 8601 time with an offset. The provider checks with `auth.test` that the token belongs to the target workspace before writing, and reads only `auth.test`, `conversations.history`, `conversations.replies` and `chat.scheduledMessages.list` (Slack also accepts writes over GET, so the daemon refuses any other GET).

- Without `sendAt`, `send` returns the message `ts` and its permalink.
- With `sendAt`, `send` returns the `scheduled_message_id` (`Q…`) and the target URL. `read` returns that ID while the schedule is listed, and the posted message's `ts` and permalink once Slack posts it. A schedule missing before its time, or no matching post 15 minutes after it, reads as `match: false`.
- `find` looks in the token's schedules (same time, created since the attempt) and then in the channel or thread for the token's own post with the same text since the attempt.
- Cancelling a schedule needs no provider mode: the daemon itself sends `chat.deleteScheduledMessage` with the stored `Q…` ID, the only write allowed after delivery. When Slack no longer has it, the daemon calls `read` with that ID: a posted message settles the receipt as delivered, a removed schedule as cancelled.
- Text is compared after decoding `&amp;`, `&lt;` and `&gt;` and unwrapping links Slack detected, so the approved mrkdwn and Slack's stored form match.

## Task outbox drafts in 訊息匣

The page also decides Atelier's own task-outbox drafts through `workspace.taskOutbox` (Atelier API 1.25), described in the [README](README.md#task-outbox-drafts). That path calls none of the providers above: each decision answers the task's approval form, and Atelier's dispatcher sends, verifies and cancels as before. Each `TaskOutboxItem` carries `id` and `revision`; `decide` refuses a revision that is no longer current, so a draft is approved or dismissed at most once whichever surface acts first.

## Slack DM accounts shared by Slack 同步

With Atelier API 1.30, `workspace.credentials.list()` returns the items the package holds, each with `sharedBy`. A DM approval that no connection binds tries, in order, the available items whose `sharedBy.id` equals the proof's `packageId` (`atelier-slack-triage`); items another package shared are never sent to Slack. The first whose `auth.test` identity binds the proof's key (same workspace, team and user) becomes the connection for that project and workspace, as `atelier-outbox.connect` would make it, and the approval binds to it. A connected account for another user is kept and the approval refused. A refusal for no usable account carries the error code `slack_account_missing`.

## GitHub replies from a received comment

A wake of `atelier-github-pr` proposes with its exact source key (`github:<GitHub user id>:<kind>:<id>`) and target, service `GitHub` and mode `direct`; anything else is refused. The draft follows its source like the other intake drafts: a newer event on the same source supersedes it, and only the page or feedback changes its text.

On approval the project's GitHub account must be the user in the key, confirmed with `GET /user`. Without an account, the available items whose `sharedBy.id` is `atelier-github-pr` are tried in order, and the first of that user becomes the connection. Items other packages shared are never sent to GitHub. A refusal carries the code `account_missing`.

For an item that is a connection (`workspace.oauth`, API 1.34) the package never reads the item itself. The approval's `connectionId` covers the connection, the item, the provider and the GitHub user id. Before the write the token is fetched again, `GET /user` must return that id, and the connection must still be the approved one with that same token; a token that rotated in between is checked again.

## People in the draft editor

API 1.38 resolves a pending task draft through `workspace.taskOutbox.mentions({id, revision, query})`.
An installed platform extension may register `<service>-mentions` with `contractVersion: 1` and
`async mentions({ target, query, request, scope })`. Return up to ten `{ id, label, detail? }`
records, with the leading @ in the label. The GitHub extension registers this feature. If absent,
the host asks the corresponding Outbox delivery feature. Never retry a failed search under another
account. The host selects the sender and allows only destination-specific reads. Its opaque scope
travels with the selected chips and must still match at approval and dispatch.

Outbox direct proposals use their own connection and the same provider code. Selecting a shared
GitHub grant for lookup never adopts it. Only approval may do that. A draft with no verifiable
sender (such as an agent handoff) keeps the regular editor. Slack DM delivery remains plain text.

Offsets are UTF-16. GitHub uses the login, Asana uses the selected user GID in an HTML anchor,
and Slack uses the member ID. Editing a label removes the association. Changing display text
never selects a different person with the same name. No search adds followers, changes access,
or posts a message.
