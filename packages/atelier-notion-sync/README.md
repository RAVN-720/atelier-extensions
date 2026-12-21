# Notion Sync

Comments on Notion pages you created become work in Atelier. Requires Atelier API 1.28 and an administrator.

- **Whose pages.** Every page the token's person created, including pages an agent created with the same token. Pages by other people are not read, so a mention there does not arrive.
- **Which task.** The task already handling the discussion, then an open task working on the page or on a page above it. Otherwise one new task for the whole group of pages; comments on its other pages join it. "Above" stops at the last page the person created.
- **Which comments.** Unresolved comments by other people that the person has not answered, from three days before the first switch-on. Pausing and resuming starts from that moment. An own reply invalidates older drafts.
- **Timing.** Notion does not mark a page as edited when someone comments, so each round reads the pages again: ordinary pages every five minutes, database rows 200 at a time. A round stays under 120 requests a minute.
- **Replies.** The task proposes a reply through 訊息匣 and posts only after approval, with the project's own Notion credential.

Setup: open 設定 → Notion 同步, paste a personal Notion token with permission to read content and comments, choose the project and enable. The token is stored in the host's encrypted extension secrets.
