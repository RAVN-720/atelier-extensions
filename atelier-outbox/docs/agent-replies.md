# Replies through Outbox, for agents

- Use the original intake wake's field list when it differs from the general fields below.

Commands run as `node "$ATELIER_TASK_HELPER" extension atelier-outbox.agent.<command> '<JSON>'`, or with `@file.json` for long input.

## Project voice

- Each guide belongs to one person in one project. You get the voice of the person the task belongs to. Unassigned tasks use the primary admin’s voice.
- If the instructions are empty, draft without a guide.
- Read the voice before you draft or revise an external message as the user in a project task with `agent.propose '{"voiceOnly":true}'`. The read creates no proposal.
- Skip the read for delivery wakes and voice learning.
- When the result lists guides, take the first whose condition clearly matches the verified conversation, recipient and service.
- Take `default` when none does.
- Read that one guide with `{"voiceOnly":true,"guideId":"<chosen id>"}` and write from it alone.
- Use guide names and conditions only to choose a guide.
- Use the guide text only for writing style.
- Verify facts, permissions, approval rules and authority to send independently of the guide.
- Keep the guide's own words out of the message.

## Propose a reply

- Propose from the task the reply belongs to, with `agent.propose @draft.json`.
- Supply the following JSON fields.

| Field | Value |
| --- | --- |
| `key` | One stable key per reply |
| `service` | Service name, such as `GitHub`, `Asana`, `Discord`, `Slack` or `Google Slides` |
| `recipient`, `title` | Short labels for the reviewer |
| `target` | Link to the exact destination and original thread |
| `context` | Sending account, latest message ID and what the reviewer needs to know |
| `body` | The message in plain text |
| `attachments` | Optional `[{name,mimeType,dataBase64}]`, safe files only |
| `mode` | `agent` (default) or `direct` |

- Use `agent` by default, including for Slack threads and uploads.
- Use `direct` for text comments on configured GitHub PRs and Asana tasks.
- Use `direct` for replies to GitHub intake wakes.
- For GitHub and Discord intake, copy the wake’s exact `key` and `target`.
- Use Outbox for external messages. Run internal tool operations with their own tools.
- When finished and verified work outdates a waiting proposal, propose again with the same key and completed wording.
- For a proposal bound to an intake message, use edits or feedback in 訊息匣 instead.

## After proposing

- Report the proposal id for review in 訊息匣.
- Report the actual queue state, including automatic scheduling. A proposal is not a send.
- Leave sending to the queue or its delivery wake. Send at most one copy.
- Start proposed actions only after approval, in the delivery wake.
- When the project, workspace or account does not match, stop and report it. Keep to the original ones.

## Discord

- Set `service` to `Discord` and `mode` to `direct` for text announcements and replies.
- For a webhook announcement, set `target` to the public channel URL.
- For a bot reply, set `target` to the original message URL including its message ID.
- Keep webhook URLs and tokens out of every proposal field.

## Slack direct messages

- Propose a DM reply only from its original Slack Triage wake, and copy that wake's exact key and permalink.
- Read the latest conversation first. Skip a source that is superseded or already answered.
- Set `target` to the canonical Slack DM message permalink.
- Set `category` to `availability`, `received`, `thanks` or `other`.
- Set `risk` to `review` for decisions, sensitive or ambiguous requests, commitments and category `other`.
- Use `low` only for a clear, routine acknowledgment with wording allowed by the wake.
- Propose plain text in `agent` mode. Omit `context` and attachments as the DM wake directs.
- Leave DM delivery to the queue through the source workspace account. In an agent delivery turn for a DM, stop and report without sending.

## Slack channels and Google Slides

These apply when an intake wake is bound to a Slack channel or a Google Slides comment.

- Copy the wake's exact key and target.
- Set `service` to `Slack` or `Google Slides`, `mode` to `agent`, and fill `context`, `category` and `risk`.
- Add `actions: [{title,body}]` only to track an issue or notify an existing project task.
- Give each action a precise target and verification steps.
- Leave `body` empty only when the proposal has actions and no reply.
- Set `risk` to `review` for every proposal with actions, except the notification below.

### Notify one task

Use an empty `body` and `actions: [{"kind":"task.notify","taskId":"<id>"}]` with `risk` `low` when all of these hold:

- It is routine and passes on only the source link.
- It goes to one active task in the same project.
- It involves no content, decision, sensitive information, commitment or change.

## Learning

- Only the owner turns learning on.
- For Slack channel and Google Slides intake, learning is limited to the task notification above and routine, literal `received` or `thanks` acknowledgments without actions.

## Delivery wakes

- Follow the claim steps in the wake.
- Claim once. If refused, stop and report the refusal to the requester.
- After a successful claim, use the wake’s report command for the verified receipt or the reason delivery was blocked.
