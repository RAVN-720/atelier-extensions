# Google Calendar for Atelier

This extension supplies the Google calendar source for Timebox. It reads busy events from the chosen calendars and synchronizes Timebox blocks to the calendar created by Atelier. The account connects through Atelier (API 1.33); a desktop OAuth client with a pasted address still works under 進階.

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
- Permissions (declared in `contributes.oauth`): `calendar.events.readonly` (read meetings), `calendar.app.created` (Atelier's own calendar), `calendar.calendarlist.readonly` (list calendars to pick from).
- Atelier keeps the Google grant and hands the package short-lived access tokens; a refused token is replaced once with a fresh one. Errors and logs carry Google's status and short reason only.
- 移除連線 stops Timebox from using Google. Atelier revokes the grant once no other extension uses the account. The 「Atelier 時間盒」 calendar stays in Google Calendar.

## 進階: your own OAuth client

A grant made with the paste flow keeps working unchanged. Connecting an account in 設定 → Google 日曆 replaces it: the stored grant is forgotten (revoke it at myaccount.google.com/permissions) and the calendar choice is kept. Google lets an app manage only the calendars it created, so the account connection may create a new 「Atelier 時間盒」; the old one stays in Google Calendar and can be deleted there.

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
