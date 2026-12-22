# Google

Connects Google accounts with OAuth so Atelier can act in Google for the person after they approve each action. First use: a Google Calendar invitation sent from the person's own calendar, approved in 訊息匣. Requires Atelier API 1.29 and an administrator.

## Setup

1. In Google Cloud Console, create a project and enable **Google Calendar API**.
2. Google Auth Platform → set up the consent screen. For a Google Workspace account choose audience **Internal**, so the grant does not expire every week. An **External** app in Testing works too, with your account as a test user, but its grants lapse after 7 days; the connection then shows 需要重新授權.
3. Clients → create an OAuth client of type **Desktop app** and download its JSON.
4. Put the whole JSON file in the Atelier vault as one item (global, or in the project the invites belong to).
5. Open 設定 → Google, press 新增連線 and pick that item. Google's consent page opens; allow every permission. The browser then fails to load `http://127.0.0.1:8765/?…`: copy that address, paste it in Atelier and press 完成連線 within 15 minutes.
6. Choose the connection's project. Repeat 新增連線 for another Google account (for example a work and a personal one).

## Connections

- Each connection is one Google account, pinned at its first authorization: re-authorizing it with another account is refused, and an account connects once.
- Each has its own OAuth client vault item and destination project; both can change later. Another client needs a new authorization.
- Permissions: `openid email` (which account) and `https://www.googleapis.com/auth/calendar.events`. Further capabilities (Gmail send, Drive read for Slides) are added in `CAPABILITIES` (`google.cjs`) and reach a connection only through its own re-authorization.
- The refresh token is kept in the package's encrypted secret store and is never shown in a view, a log or an error. Access tokens stay in memory. Errors carry Google's status and short reason only.
- 移除連線 revokes the grant at Google and deletes the connection; the vault item stays.
- Every six hours, and a minute after start, each connection refreshes its token so a lapsed grant shows up before an invite needs it.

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
- The event goes on the primary calendar of the connection whose project is the draft's project; `account` picks one when several share the project. No matching connection, several without `account`, or one that needs re-authorization is refused.
- Google sends the invitations (`sendUpdates=all`).

`execute({ mode, draft, request?, projectId?, externalId?, since? })`:

- `send` returns `{ id, url }`: the event id and its Google Calendar link.
- `read` with `externalId` returns `{ id, url, match }`: `match` compares title, description, location, times and zone, recurrence, guests (the organizer's own entry aside), the Meet link and the draft marker. A deleted event reads as `match: false`.
- `find` with `since` returns `{ id, url, match: true }` or `null`.
- Write once: the event id (`atelier` + base32hex of the draft's SHA-256) and `extendedProperties.private.atelierDraft` derive from the draft, so `find` looks the event up by id after a lost response, and Google refuses a second event with the same id (a repeated `send` reports the existing one). A deliberately repeated invite needs another `key`.
- `request(path, method, body)` resolves against `https://www.googleapis.com/calendar/v3` as in the contract. Without one, the feature picks the connection itself from `projectId` and `draft.account`. `connect({ projectId, account? })` returns `{ connection: { id, email }, request }` for a host that gates writes itself, and `write(draft)` returns the one write a draft allows: `{ method: 'POST', path: '/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1', body }`.

Run `npm test` for offline tests against a simulated Google.
