# Google Calendar

Connect your account in 設定 → Google 日曆. Enter a title and times to add an event to your primary calendar. Timebox continues to read busy events and synchronize blocks in its own calendar. Requires Atelier API 1.36.

## Task requests

Use `atelier-google-calendar.agent.operations` for accounts and [Google Calendar v3 methods](https://developers.google.com/workspace/calendar/api/v3/reference), including calendar settings, free/busy, event changes, sharing, calendar lists and notification channels. Use the exact operation name, a map of path parameters, query parameters and the documented JSON body when needed.

```sh
node "$ATELIER_TASK_HELPER" extension atelier-google-calendar.agent.request '{"key":"next-events","operation":"events.list","path":{"calendarId":"primary"},"query":{"maxResults":5,"singleEvents":true,"orderBy":"startTime","fields":"items(id,summary,start,end)"}}'
```

Specify `account` if multiple accounts are listed. The person reviews the exact request in 設定 → Google 日曆 before Google receives it, including reads. Check `atelier-google-calendar.agent.result` with the returned `id`. Keep the same key on retry and check Google before repeating an uncertain write. Use the Outbox invitation flow for invitations requiring message review. Only use accounts and calendars you have permission to access.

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

- Timebox uses one Google account. Connecting it again refreshes the connection; another account needs 移除連線 first.
- When Google stops accepting the connection, the settings page shows 需要重新連接 and the 日曆 view says where to go. 重新連接 opens Google's page for the same account.
- Approve `https://www.googleapis.com/auth/calendar` to manage calendars, events and sharing as your account. Existing Timebox grants remain usable until you reconnect to enable broader operations. Timebox uses `calendar.events.readonly` (read meetings), `calendar.app.created` (Atelier's own calendar), `calendar.calendarlist.readonly` (list calendars to pick from).
- Atelier keeps the Google grant and hands the package short-lived access tokens; a refused token is replaced once with a fresh one. Errors and logs carry Google's status and short reason only.
- 移除連線 stops Timebox from using Google. Atelier revokes the grant once no other extension uses the account. The 「Atelier 時間盒」 calendar stays in Google Calendar.

## 進階: your own OAuth client

A grant made with the paste flow keeps working unchanged. Connecting an account in 設定 → Google 日曆 replaces it: the stored grant is forgotten (revoke it at myaccount.google.com/permissions) and the calendar choice is kept. If the original calendar is unavailable, the account connection may create a new 「Atelier 時間盒」; the old one stays in Google Calendar and can be deleted there.

1. In Google Cloud Console create a project, enable **Google Calendar API**, set up the consent screen and create a **Desktop app** client. Download its JSON.
2. Copy it to the daemon host with owner-only permissions:
   `ssh <daemon-host> 'umask 077; mkdir -p "$HOME/Library/Application Support/atelier/google-calendar" && cat > "$HOME/Library/Application Support/atelier/google-calendar/client.json"' < ~/Downloads/client_secret_XXXX.json`
   The host needs SOPS and `~/.config/sops/age/keys.txt`, the same vault as the host website-credential vault.
3. In the day panel's 日曆 view: 「在瀏覽器打開授權頁」 (`timebox.googleAuthStart`), allow every permission.
4. The browser then fails to load `http://127.0.0.1:8765/?…code=…`; paste that address within 15 minutes and press 連線 (`timebox.googleAuthFinish`).
- Host fallback for steps 3–4: `npm run -s call -- timebox.googleAuthUrl '{}'`, then `npm run -s call -- timebox.googleConnect '{"code":"<address>"}'`. A paste-flow connection replaces an account connection.
- An External app left in Testing gets refresh tokens that expire after 7 days; the 日曆 view then shows `needs_reauth` and the same two steps.
- A grant from before the calendar-list scope keeps reading the primary calendar, and the view asks the user to reauthorize once.
- The refresh token is SOPS-encrypted in `google-calendar/token.enc.json`; access tokens stay in memory.
- `timebox.calendarStatus` shows the source and `lastError`; `timebox.googleDisconnect` stops using Google, either kind of connection.
