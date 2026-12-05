# Google Calendar for Atelier

This extension supplies the Google calendar source for Timebox. It authorizes a desktop OAuth client with PKCE, reads busy events from the chosen calendars, and synchronizes Timebox blocks to the calendar created by Atelier.

The package requires an Atelier host with the calendar extension API declared in `engines.atelier`. It registers `google` with `context.calendars.registerProvider`. The host supplies calendar time conversion and scoped artifact storage with its existing encrypted vault. The connector retains the `client.json`, `pending.json`, `token.enc.json`, and `state.json` keys under the legacy `google-calendar` data directory so existing connections and selections survive the move.

Run `npm test` for offline connector tests. Create the install archive with
`npm pack`, unpack it into `<dataDir>/extensions/atelier-google-calendar/`,
and add `atelier-google-calendar` to the host's `extensions.json` enabled list.
Restart the daemon and inspect `/health.extensions`.

When the daemon already has a Google grant, retain its existing data directory.
The connector keeps that grant and the selected calendars.

## Google Calendar setup (by the user, once)

1. In Google Cloud Console create a project, enable **Google Calendar API**.
2. Google Auth Platform → set up the consent screen: Audience **External** (or **Internal** for a Workspace account), add your Google account as a test user.
3. Clients → create a **Desktop app** client and download its JSON.
4. Copy it to the daemon host with owner-only permissions:
   `ssh <daemon-host> 'umask 077; mkdir -p "$HOME/Library/Application Support/atelier/google-calendar" && cat > "$HOME/Library/Application Support/atelier/google-calendar/client.json"' < ~/Downloads/client_secret_XXXX.json`
   The host needs SOPS and `~/.config/sops/age/keys.txt`, the same vault as the host website-credential vault.
5. In the day panel's 日曆 view: 「在瀏覽器打開授權頁」 (`timebox.googleAuthStart`), allow every permission.
6. The browser then fails to load `http://127.0.0.1:8765/?…code=…`; paste that address within 15 minutes and press 連線 (`timebox.googleAuthFinish`). 「Atelier 時間盒」 appears in Google Calendar and the view lists the user's calendars.
- Host fallback for steps 5–6: `npm run -s call -- timebox.googleAuthUrl '{}'`, then `npm run -s call -- timebox.googleConnect '{"code":"<address>"}'`.
- An External app left in Testing gets refresh tokens that expire after 7 days; the 日曆 view then shows `needs_reauth` and the same two steps. Publishing the app (it stays unverified, fine for personal use) ends the weekly reconnect.
- Scopes: `calendar.events.readonly` (read meetings), `calendar.app.created` (Atelier's own calendar), `calendar.calendarlist.readonly` (list calendars to pick from). A grant from before the calendar-list scope keeps reading the primary calendar, and the view asks the user to reauthorize once.
- The refresh token is SOPS-encrypted in `google-calendar/token.enc.json`; access tokens stay in memory. Errors and logs carry Google's status and short reason only.
- `timebox.calendarStatus` shows the source and `lastError`; `timebox.googleDisconnect` stops using Google (revoke at myaccount.google.com/permissions).
