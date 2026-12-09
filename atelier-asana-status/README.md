# Asana task status

Reads linked Asana tasks for Atelier reference badges. A completed task is Completed. An open task with any unfinished prerequisite is Blocked. Other open tasks are Incomplete. Failed reads retain the last confirmed status in Atelier.

Install this provider on an Atelier host with API 1.21 or later. Store the Asana read token in the project vault as `ASANA_API_KEY`, or set the project's `ASANA_API_KEY_NAME` to its Asana token variable. The provider uses read-only requests to the Asana tasks and task dependencies endpoints and follows dependency pagination. Atelier owns polling and caching.
