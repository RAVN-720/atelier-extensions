# Google Calendar

Connect one or more accounts in 設定 → Google 日曆. Open an account to select the calendars Timebox reads, set where new blocks are written, or create an event in its primary calendar or another calendar with write access. Timebox continues to read busy events and synchronize blocks in its own calendar. Requires Atelier API 1.36.

## Task requests

Use `atelier-google-calendar.agent.operations` for accounts and [Google Calendar v3 methods](https://developers.google.com/workspace/calendar/api/v3/reference), including calendar settings, free/busy, event changes, sharing, calendar lists and notification channels. Use the exact operation name, a map of path parameters, query parameters and the documented JSON body when needed.

```sh
node "$ATELIER_TASK_HELPER" extension atelier-google-calendar.agent.request '{"key":"next-events","operation":"events.list","path":{"calendarId":"primary"},"query":{"maxResults":5,"singleEvents":true,"orderBy":"startTime","fields":"items(id,summary,start,end)"}}'
```

Specify `account` if multiple accounts are listed.

Read-only operations run immediately with the connected account and skip Outbox. On success, use the `result` returned with `state: "completed"`. Writes return `state: "pending"` and run once after approval in Outbox. Only the requesting task can retrieve the result. Check `atelier-google-calendar.agent.result` with the returned `id`. Keep the same key on retry and check Google before repeating an uncertain write. Use the Outbox invitation flow for invitations requiring message review. Only use accounts and calendars you have permission to access.

## Timebox

The package requires an Atelier host with the calendar extension API declared in `engines.atelier`. It registers `google` with `context.calendars.registerProvider`. The host supplies calendar time conversion and scoped artifact storage with its existing encrypted vault. The connector retains the `client.json`, `pending.json`, `token.enc.json`, and `state.json` keys, plus `account.json` for an account connected through Atelier (a vault handle and the email, no token), under the legacy `google-calendar` data directory so existing connections and selections survive the move.

Run `npm test` for offline connector tests. Create the install archive with
`npm pack`, unpack it into `<dataDir>/extensions/atelier-google-calendar/`,
and add `atelier-google-calendar` to the host's `extensions.json` enabled list.
Restart the daemon and inspect `/health.extensions`.

When the daemon already has a Google grant, retain its existing data directory.
The connector keeps that grant and the selected calendars.

## Setup

1. Open 設定 → Google 日曆 and press 連接 Google 帳號.
2. Choose where Atelier keeps the account (全域 or one project), then press 連接 Google. Google's sign-in page opens in your browser.
3. Sign in, press 允許, and return to Atelier. 「Atelier 時間盒」 appears in Google Calendar, and the day panel's 日曆 view lists your calendars.

An administrator sets up Google once in 設定 → 憑證 → 連線應用程式.

- Press 連接 Google 帳號 again to add another account. Existing selections stay with that account. Each additional account stores its grant handle and selection separately under an opaque prefix. The accounts.json index keeps the list of prefixes and the Timebox destination.
- Select any number of sources per account and press 儲存. An empty selection stops reading meetings from that account. The day panel lists each account’s calendars separately. Timebox merges meetings with matching iCalendar identifiers and start and end times.
- Choose 將新時間盒寫入此帳號 to change the destination of new Timebox blocks. Existing blocks still update on their original account. If the destination is disconnected, choose another explicitly to resume writes. The extension never moves blocks between accounts automatically.
- When Google stops accepting the connection, the settings page shows 需要重新連接 and the 日曆 view says where to go. 重新連接 opens Google's page for the same account.
- Approve `https://www.googleapis.com/auth/calendar` to manage calendars, events and sharing as your account. Existing Timebox grants remain usable until you reconnect to enable broader operations. Timebox uses `calendar.events.readonly` (read meetings), `calendar.app.created` (Atelier's own calendar), `calendar.calendarlist.readonly` (list calendars to pick from).
- Atelier keeps the Google grant and hands the package short-lived access tokens; a refused token is replaced once with a fresh one. Errors and logs carry Google's status and short reason only.
- 移除連線 stops Timebox from using only that account. Atelier revokes the grant once no other extension uses the account. The 「Atelier 時間盒」 calendar stays in Google Calendar.

## Your own OAuth client

A grant made with the paste flow keeps working unchanged. Adding another account from the list keeps the legacy grant. Choosing 連接 Google 帳號 inside the legacy connection verifies its primary calendar against the Google account before replacing it. If ownership cannot be verified, add a separate connection from the list. Disconnected, unidentified legacy calendars stay reserved for their original account. After a verified migration, the stored grant is forgotten (revoke it at myaccount.google.com/permissions) and the calendar choice is kept. If the original calendar is unavailable, the account connection may create a new 「Atelier 時間盒」; the old one stays in Google Calendar and can be deleted there.

1. In Google Cloud Console create a project, enable **Google Calendar API**, set up the consent screen and create a **Desktop app** client. Download its JSON.
2. Copy it to the daemon host with owner-only permissions:
   `ssh <daemon-host> 'umask 077; mkdir -p "$HOME/Library/Application Support/atelier/google-calendar" && cat > "$HOME/Library/Application Support/atelier/google-calendar/client.json"' < ~/Downloads/client_secret_XXXX.json`
   The host needs SOPS and `~/.config/sops/age/keys.txt`, the same vault as the host website-credential vault.
3. In the day panel's 日曆 view: 「在瀏覽器打開授權頁」 (`timebox.googleAuthStart`), allow every permission.
4. The browser then fails to load `http://127.0.0.1:8765/?…code=…`; paste that address within 15 minutes and press 連線 (`timebox.googleAuthFinish`).
- Host fallback for steps 3–4: `npm run -s call -- timebox.googleAuthUrl '{}'`, then `npm run -s call -- timebox.googleConnect '{"code":"<address>"}'`. Use the paste flow only before linking the original slot to an Atelier account. Once linked, reconnect from settings.
- An External app left in Testing gets refresh tokens that expire after 7 days; the 日曆 view then shows `needs_reauth` and the same two steps.
- A grant from before the calendar-list scope keeps reading the primary calendar, and the view asks the user to reauthorize once.
- The refresh token is SOPS-encrypted in `google-calendar/token.enc.json`; access tokens stay in memory.
- `timebox.calendarStatus` shows the source and `lastError`; `timebox.googleDisconnect` disconnects a single connection. With several connections, remove the intended account in Settings.
