# Checking outbox delivery

The daemon supplies an approved draft and a JSON request function scoped to the service. The two features, `github-outbox` and `asana-outbox`, expose `contractVersion: 1` and `execute(input)`. The daemon passes `request(path, method = 'GET', body?)`. It resolves paths against `https://api.github.com` or `https://app.asana.com/api/1.0`, sends JSON and returns a promise of the parsed response body. A network error, redirect or non-success status rejects the promise. The provider propagates request errors and throws on invalid targets or unexpected IDs.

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

For a PR target, remove the fragment from the review link above. The equivalent legacy task link is `https://app.asana.com/0/2/3`. Use the exact approved HTML for rich text, including the body tags. Reformatting by the service counts as a mismatch. The [provider tests](provider.test.cjs) exercise all seven operations and recovery against simulated API responses.
