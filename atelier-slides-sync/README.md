# Google Slides comment sync

Comments and replies on Google Slides become work in Atelier. Requires Atelier API 1.29 and an administrator.

**Connections.** Each connection is one Google account with its own vault item, destination project, scope and read positions. The same account connects once. The project can change at any time: comments not delivered yet and later ones go to the new project, delivered ones stay where they are, and decks that only the new project watches start at the change.

**Setup.** Open 設定 → Google 簡報留言, press 新增連線, pick the vault item, choose the project and enable. The item holds the authorized-user JSON Google's own tools write, `{"client_id","client_secret","refresh_token"}`; other keys are ignored. The refresh token comes from an OAuth client with the Drive API enabled and the scope `https://www.googleapis.com/auth/drive.readonly`. A Calendar-only grant is insufficient. The package keeps only a handle to the item and reads the value from the vault each round, so a replaced value applies at once; a value of another Google account is refused. This extension uses no Drive writes.

**Scope.** Every connection reads the decks and threads its project watches. Two options add all owned presentations and personally relevant threads on accessible presentations: mentions and assignments to the primary email and discussions the person takes part in. Either option routes matching links from across the account to the chosen project, so use an account appropriate for it. Enabling or resuming starts a new window and excludes earlier comments; an option added while enabled starts at that moment for the files it adds. When two connections share a project, each comment arrives once.

**Rounds.** The background job checks every five minutes. It reads paginated comments directly, including replies and actions to resolve or reopen a thread. File modification time is not a reliable signal for comments. Broad discovery scans every matching Drive file and can take longer than one interval. Only files returned by the Drive user corpus or explicitly watched by URL are reachable. Aliases, edits to existing comments and deletions are not new events. Failure leaves a file's checkpoint unchanged. Retries overlap by five minutes and skip what was delivered. The host selects the responsible task. Own replies invalidate older proposals.

**Upgrading from 1.0.** The connection keeps its project, scope and read positions, and keeps using the credentials entered before. Picking a vault item for it deletes them from the extension's secret store.

The task stores a link and source identifiers. The task agent needs independent project-authorized access to read the discussion in context. Install Outbox for approval and delivery. A missing grant, ambiguous identity or a superseding reply must stop delivery.
