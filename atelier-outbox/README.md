# Atelier outbox

The daemon invokes `github-outbox` and `asana-outbox` with an approved draft and a service-scoped JSON request function. Only `send` writes. Use `read` with the receipt ID to compare the remote content and `find` after an interrupted write to look up a matching result. A missing result does not establish that a write failed. Comment lookup checks the authenticated author, time, target, thread and exact body. Resource updates compare the current field.

GitHub accepts pull request URLs and review comment links ending in `#discussion_r123`. Asana accepts task links under `/0/project/task` and `/1/workspace/project/projectId/task/taskId`. Supply Asana rich text as a complete HTML body. Service-side changes to markup count as a mismatch. Attachment links are already part of the approved body.
