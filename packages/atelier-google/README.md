# Google Account

Connects Google accounts so Atelier can act in Google for the person after they approve each action. First use: a Google Calendar invitation sent from the person's own calendar, approved in 訊息匣. Requires Atelier API 1.34.

## Setup

1. Open 設定 → Google 帳號 and press 連接 Google 帳號.
2. Choose where Atelier keeps the account (全域 or one project), then press 連接 Google. Google's sign-in page opens in your browser.
3. Sign in, press 允許, and return to Atelier. The account appears in the list.
4. Open the account and choose which projects may send its invitations. Press 連接 Google 帳號 again for another account (for example a work and a personal one).

An administrator sets up Google once in 設定 → 憑證 → 連線應用程式.

## Connections

- Each connection is one Google account. An account connects once: connecting it again refreshes the same connection.
- When Google stops accepting the connection (password change, removed access, missing permission), it shows 需要重新連接. 重新連接 opens Google's page for the same account; another account is refused.
- Choose one or more projects for each account. Clear all of them to pause invitations without disconnecting. Existing single-project settings are preserved.
- Permission: `https://www.googleapis.com/auth/calendar.events` (declared in `contributes.oauth`; Atelier adds the sign-in identity itself).
- Atelier keeps the Google grant. The package asks Atelier for a short-lived access token per use and never sees the refresh token or the client secret.
- 移除連線 deletes the connection. Atelier revokes the grant at Google once no other extension uses the account.
- Every six hours, and a minute after start, each connection checks its token so a lapsed grant shows up before an invite needs it.

### 進階: your own OAuth client

Connections made before 1.2.0 used a Google OAuth client from the vault and a pasted address. They keep working unchanged. Pressing 重新連接 on one moves it onto an Atelier connection of the same account: the connection keeps its project, its old grant is revoked at Google and its client vault item is released.

The same flow is still available under 進階 on the settings page:

1. In Google Cloud Console, create a project, enable **Google Calendar API**, set up the consent screen and create an OAuth client of type **Desktop app**. Put its JSON in the vault as one item.
2. Under 進階, press 用 OAuth 用戶端新增連線 and pick that item. After 允許, the browser fails to load `http://127.0.0.1:8765/?…`: paste that address in Atelier and press 完成連線 within 15 minutes.
3. Such a connection keeps its refresh token in the package's encrypted secret store; 移除連線 revokes it at Google and keeps the vault item.

## Calendar invites for the outbox

The package registers the feature `google-outbox` (`contractVersion: 1`), which follows the outbox delivery contract in `atelier-outbox/CONTRACT.md`. Draft:

```json
{
  "action": "calendar.invite",
  "title": "Quarterly planning",
  "body": "Agenda: roadmap and staffing.",
  "start": "2027-01-13T14:00",
  "end": "2027-01-13T15:00",
  "timeZone": "Asia/Taipei",
  "attendees": ["kai@example.org", "lin@example.net"],
  "recurrence": "RRULE:FREQ=MONTHLY;BYDAY=2WE",
  "location": "Room 3",
  "meet": true,
  "account": "mei@example.com",
  "key": "optional"
}
```

- `start`/`end` are wall-clock times (`YYYY-MM-DDTHH:MM[:SS]`) in the IANA `timeZone`. `body` becomes the event description and may be empty.
- `attendees`: 1–100 addresses (strings or `{email}`). `recurrence`: an RFC 5545 line or a list (`FREQ=…` gets `RRULE:`). `meet: true` adds a Google Meet link. `location`, `recurrence`, `meet`, `account`, `key` and `target` (a `https://calendar.google.com/…` link, ignored) are optional.
- The event goes on the primary calendar of the connection that includes the draft's project; `account` picks one when several share the project. No matching connection, several without `account`, or one that needs re-authorization is refused.
- Google sends the invitations (`sendUpdates=all`).

`execute({ mode, draft, request?, projectId?, externalId?, since? })`:

- `send` returns `{ id, url }`: the event id and its Google Calendar link.
- `read` with `externalId` returns `{ id, url, match }`: `match` compares title, description, location, times and zone, recurrence, guests (the organizer's own entry aside), the Meet link and the draft marker. A deleted event reads as `match: false`.
- `find` with `since` returns `{ id, url, match: true }` or `null`.
- Write once: the event id (`atelier` + base32hex of the draft's SHA-256) and `extendedProperties.private.atelierDraft` derive from the draft, so `find` looks the event up by id after a lost response, and Google refuses a second event with the same id (a repeated `send` reports the existing one). A deliberately repeated invite needs another `key`.
- `request(path, method, body)` resolves against `https://www.googleapis.com/calendar/v3` as in the contract. Without one, the feature picks the connection itself from `projectId` and `draft.account`. `connect({ projectId, account? })` returns `{ connection: { id, email }, request }` for a host that gates writes itself, and `write(draft)` returns the one write a draft allows: `{ method: 'POST', path: '/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1', body }`.

Run `npm test` for offline tests against a simulated Google.
