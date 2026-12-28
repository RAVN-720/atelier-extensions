# GitHub

Connects GitHub accounts to Atelier. New pull request comments, reviews and review requests become tasks, and the
package reads pull request status, review events, deployments and publication evidence for the rest of Atelier. It
needs Atelier API 1.35 and runs in the workspace's daemon. Sync is read-only. The service can also submit reviewed actions allowed by the connected account.

## Connections

設定 → GitHub lists the connected accounts, one per GitHub user (the numeric id, so a renamed login stays the same
connection). Each is authorized in one of two ways, and either can replace the other for the same user:

- 連接 GitHub signs in through the workspace's GitHub App. Choose a project under 誰能使用: a connection kept to one
  person is refused, because background sync runs without that person. 重新連接 accepts only the same person, also after
  their GitHub login was renamed. If no repositories are accessible yet, choose them in the browser.
  The open account page checks for access automatically. Once repositories are visible, add a sync rule directly.
  管理 GitHub 儲存庫權限 lets the person change access later. The App needs Pull requests (read and write), Contents, Commit statuses, Deployments
  and Metadata (read) for sync. Additional task operations depend on the installed App's grants. For example, opening an issue needs Issues write, creating a release needs Contents write, dispatching a workflow needs Actions write and creating a repository needs Administration write. An unavailable grant leaves the action unavailable even when a request was approved here.
- 指定憑證 takes a personal access token from the vault. It reads the repositories the token can.

The package stores a handle and never a token. Each round takes the current token from the host and uses it only
against `https://api.github.com`. 移除連線 stops syncing and clears the read history; tasks stay. The item is also shared
with `atelier-outbox`, which holds it separately so an approved reply can go out from the same account. When a picked
item is refused, what that pick gave `atelier-outbox` is taken back.

## Sync rules

An account has any number of rules. A rule is for one owner (an organization or a personal account, by its id, with
every repository the connection can read there, also ones added later) or for one repository. It has a destination
project, a workflow for new tasks and five switches: comments and reviews on my pull requests, new
ones on pull requests I review or took part in, comments that mention me, reviews requested from me, and whether bots
count. Comments and reviews count from the moment their switch turns on. When review requests are enabled,
the first sync also picks up outstanding personal requests on open pull requests, regardless of age. Existing rules
get the same pass on upgrade. The original request id prevents duplicate tasks across retries and reactivation.

- Adding rules for several owners and repositories at once gives each its own rule with the same settings, to be changed
  apart afterwards.
- Each owner and each repository has at most one rule. A repository's own rule replaces its owner's entirely, also while
  it is paused, which keeps one repository out of an owner's rule. A repository without a rule is not read.
- Changing a rule ends the reading of its own repositories only. The other rules go on where they are.
- When a repository goes from one enabled rule to another, because a rule was added or removed or the repository was
  transferred, it keeps its place. For each switch both rules have on, what came under the first rule and was not read
  yet is delivered as the new rule says. A switch that only the new rule has on counts from the move, and what
  concerned only a switch the new rule has off is dropped, as when it is turned off in one rule.
- What waits for its next try moves along too. An event Atelier recorded under the earlier project is finished
  there: access to that project ends only after that, the next time the page is open.
- The person's own words, once read, always reach Atelier, in every project with a task for the pull request, also when
  the rule is stopped, paused or removed after that. A paused repository is not read.
- A repository whose rule is paused or removed forgets its place and starts anew later. What waited stays over a pause;
  without a rule it is named on the account's page.
- When a rule's project or workflow is gone, that rule stops reading and says what to choose. Rate limits, a refused
  credential and the size of a round concern the whole account.
- An account from 2.0.0 that read every repository gets one rule per owner known then; chosen repositories get one
  each. Places, switch times and what waited carry over. A new owner needs its own rule. When no repository could be
  read yet, the setting waits, shown on the account's page, and becomes the rules at the first listing that has one.

## Reading and handing over

- In Outbox, the arrow next to 略過 can skip future GitHub notifications in this project from one sender, one PR,
  that sender in that PR, the repository, or that sender in the repository. Sender choices require a verified GitHub
  user ID. Rules follow numeric user and repository IDs across renames. Remove them in 忽略規則.
- Every pull request has one task. While it is open, later comments go to it.
- Issue comments, review comments and submitted reviews count. A review that only wraps inline comments does not count
  a second time. The account's own comments never open a task, and settle what came before them in the same place.
- A review comment counts from the moment its review was submitted. The comments of a new review are read with it, since
  submitting does not always move them in the repository's own listing. One whose review is not listed yet waits for it.
- Two accounts with the same destination project each get their own events (`recipient` is the numeric account id).
- Taking part means that the person's review is being asked for, or that they reviewed or commented there before the new
  words. Finding out costs a few requests, only for a pull request of someone else with new words that do not mention
  the person. In rules made before 2.3.0 this switch is off.
- A mention is the exact login outside code and quoted text, so `@mei-ling` does not mention `mei`.
- A review requested from a team opens nothing: the App's permissions do not include reading teams, so membership
  cannot be checked. A request to the person does.
- Renamed and transferred repositories continue under their new name. A repository that can no longer be read is named
  on the page, and the others continue.
- A round is bounded (100 repositories, 600 requests) and the next continues where it stopped. Unchanged lists cost no
  quota (ETag). `Retry-After` and rate limits are respected, and a tenth of the quota is left for other uses. A
  repository is read first and handed over oldest first after that, from a stored queue, so a restart or a failure in
  the middle neither loses nor repeats an item. A repository that needs several rounds hands over after the last.
- An item Atelier does not take is tried again after 4 and 15 minutes, 1, 4 and 12 hours, while the others go on. After
  that, or at once when no retry can help, the page names it with a link and 略過; 立即同步 tries it once more. When the
  refusal is about a stored secret, the title and file path are left out.
- A repository with GitHub's Pull requests feature turned off has nothing to read and is not reported as a problem. When
  the feature is turned on again, reading goes on from the same place.
- A pull request or listing that cannot be read is named on the page and holds back nothing else. The pull request is
  read again every round at first and less often the longer it lasts, at most 50 per repository and round; 立即同步 does
  not wait. Its own items wait 10 minutes to keep their order. One that is gone from a readable repository is given up.
- A repository is checked by its id, so another one that took over its name is never read or delivered.
- What was already waiting to become a task, and what the page names, stays over a pause and goes to the destination
  chosen by then. Reading starts at the new moment. Removing a connection stops its round and clears all of it.

A task reads its pull request with

```
node "$ATELIER_TASK_HELPER" extension atelier-github-pr.agent.read '{"url":"https://github.com/harbor/ship/pull/6"}'
```

It returns the metadata, conversation, review threads and diff by file, with `truncated` and `omitted` where content was
cut. `thread`, `file` and `offset` read more. Only pull requests in repositories whose rule has the task's own project
as its destination can be read, also while that rule is paused. Replies go through 訊息匣 (`atelier-outbox`) and wait for approval.

## Readers for Atelier

These work without a connection, with the credentials Atelier passes in. A connection can help when the repository's
rule has the task's project (`projectId`, API 1.35) as its destination, syncing or not. Its quota never counts against
Atelier's.

- Status is read with the connection first. When it may not read the pull request, Atelier's credentials do.
- Events are read with Atelier's credentials first, because `byViewer` must mean the account the agents work with. The
  connection is used only when those are missing, refused or cannot see the pull request, and Atelier has no other
  credential to try (`moreCredentials`). `byViewer` is then always false, so the words of the person who connected are
  not lost; a reply sent from their account may wake a waiting stage once. A cursor stays valid across both.

What they return:

- `github` pull request status: up to 20 pull requests per GraphQL request, at most four at a time, one result per URL.
  Preview environments count only for the exact current head. The newest deployment of each environment wins;
  Production is ignored. URLs must be HTTP or HTTPS without credentials.
- `github-pr-events` (behind `wait-external`): `readEvents({url, cursor, projectId, readGraphql, onRateLimit})` returns reviews,
  comments, merge and close after the cursor, oldest first, with `byViewer` and `waitingOn`. The cursor is JSON
  `{at, ids}`. It reads the latest 100 reviews and comments and the first 100 threads with their latest 50 comments.
- `github` repository publication (from `atelier-github-publication`): `readPullRequest`, `compareCommits` and the
  repository evidence reader. Where both packages are installed, Atelier 1.35 loads only this one.
- `github-commit-status`: proves a merged version is deployed by a commit status, using the `gh` command Atelier passes
  in, within 14 requests per probe. Declare it in the Review's `deploymentTargets`:

```json
{"provider": "github-commit-status", "label": "staging",
 "identity": {"statusContext": "ci/circleci: apply-staging-all"}}
```

`statusContext` is the exact status name. Without `releaseCommit`, the status must be on the merged commit, or on one of
the newest 20 commits of the branch the pull request merged into that contains it. With
`"repository": "owner/name", "releaseCommit": "contains-merged-sha"` it is read on that repository's default branch: on
a commit whose message contains the full merged SHA, or on a later commit of the release line that reports this
`statusContext` and bumps a newer version containing it. A missing or pending status keeps the target pending; `failure`
or `error` on the newest commit that contains the merge fails verification with the job and its link. Other keys are
refused; `context` is reserved by Atelier.

## Development

`npm run build` builds the settings page and `npm test` runs offline: `fixture.cjs` stands in for GitHub and the host.


## Task operations

Connect the account in Settings → GitHub. From the task, call `atelier-github-pr.agent.operations` to list operations and available accounts. Submit `atelier-github-pr.agent.request` with the account identifier, operation, a unique key for that action and the listed parameters.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. The provider's existing grants still apply. Use `atelier-github-pr.agent.result` with the returned id for up to 24 hours. If the outcome is uncertain, check the remote state before starting another request.

Inbox ignore rules apply before delivery to a task. The queue keeps only a category label for a recognized short message. A muted event advances the read position without sending a reply.
