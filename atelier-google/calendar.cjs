'use strict'

const { createHash } = require('node:crypto')

const ACTION = 'calendar.invite'
const EVENTS = '/calendars/primary/events'
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/
const RECURRENCE = /^(?:RRULE|EXRULE|RDATE|EXDATE)[:;][^\r\n]{1,500}$/
const EMAIL = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/
const EVENT_LINK = /^https:\/\/(?:www\.google\.com\/calendar\/|calendar\.google\.com\/)/
const CALENDAR = 'https://calendar.google.com/calendar/r'
const BASE32HEX ='0123456789abcdefghijklmnopqrstuv'

function check(ok, message = 'Invalid calendar invite draft or provider result') {
  if (!ok) throw new Error(message)
}
const optionalText = (value, max) => {
  if (value === undefined || value === null || value === '') return ''
  check(typeof value === 'string' && value.length <= max && !value.includes('\0'))
  return value
}

function validZone(timeZone) {
  try {
    return typeof timeZone === 'string' && !!new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone
  } catch {
    return false
  }
}

/** Epoch ms of a wall-clock time in an IANA zone. In a DST gap the later offset applies. */
function instant(local, timeZone) {
  const m = LOCAL_TIME.exec(local)
  check(m)
  const [y, mo, d, h, mi, s = '0'] = m.slice(1).map(Number)
  const wall = Date.UTC(y, mo - 1, d, h, mi, s)
  const date = new Date(wall)
  check(date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d && h < 24 && mi < 60 && s < 60)
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const offset = (at) => {
    const p = Object.fromEntries(format.formatToParts(new Date(at)).map((x) => [x.type, x.value]))
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at
  }
  const guess = wall - offset(wall)
  return wall - offset(guess)
}

const seconds = (local) => (local.length === 16 ? local + ':00' : local)

/**
 * The approved draft in one canonical form. Shape (all times are wall-clock times in `timeZone`):
 * `{ action: 'calendar.invite', title, body?, start, end, timeZone, attendees, recurrence?, location?, meet?, account?, key?, target? }`
 */
function parseInvite(draft) {
  check(draft && typeof draft === 'object' && draft.action === ACTION)
  const title = optionalText(draft.title, 1024).trim()
  check(title)
  const body = optionalText(draft.body ?? draft.description, 8192)
  const location = optionalText(draft.location, 1024).trim()
  check(validZone(draft.timeZone))
  const timeZone = draft.timeZone
  check(typeof draft.start === 'string' && typeof draft.end === 'string')
  const start = seconds(draft.start), end = seconds(draft.end)
  check(instant(start, timeZone) < instant(end, timeZone))
  const raw = Array.isArray(draft.attendees) ? draft.attendees : []
  const attendees = [...new Set(raw.map((a) => (typeof a === 'string' ? a : a?.email)).map((a) => String(a ?? '').trim().toLowerCase()))].sort()
  check(attendees.length >= 1 && attendees.length <= 100 && attendees.every((a) => EMAIL.test(a)))
  let recurrence = draft.recurrence ?? []
  if (typeof recurrence === 'string') recurrence = [recurrence]
  check(Array.isArray(recurrence) && recurrence.length <= 10)
  recurrence = recurrence.map((line) => (typeof line === 'string' && /^FREQ=/i.test(line.trim()) ? 'RRULE:' + line.trim() : line))
  check(recurrence.every((line) => typeof line === 'string' && RECURRENCE.test(line)))
  check(draft.meet === undefined || typeof draft.meet === 'boolean')
  const account = draft.account === undefined || draft.account === null ? null : String(draft.account).trim().toLowerCase()
  check(account === null || EMAIL.test(account))
  const key = draft.key === undefined || draft.key === null ? null : String(draft.key)
  check(key === null || (key.length > 0 && key.length <= 200))
  check(draft.target === undefined || (typeof draft.target === 'string' && /^https:\/\/calendar\.google\.com\/\S*$/.test(draft.target)))
  return { title, body, start, end, timeZone, attendees, recurrence, location, meet: draft.meet === true, account, key }
}

/** Same draft, same digest: the event id and the private marker both derive from it, so a draft creates one event at most. */
function digest(invite) {
  const { account, ...content } = invite
  return createHash('sha256').update(JSON.stringify(content)).digest()
}
function base32hex(bytes) {
  let bits = 0, value = 0, out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32HEX[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out
}
/** Google event ids are 5–1024 characters from base32hex (a–v, 0–9). */
const eventId = (invite) => 'atelier' + base32hex(digest(invite)).slice(0, 40)
const marker = (invite) => digest(invite).toString('hex')

/** The event resource Google gets. */
function eventBody(invite) {
  return {
    id: eventId(invite),
    summary: invite.title,
    ...(invite.body ? { description: invite.body } : {}),
    ...(invite.location ? { location: invite.location } : {}),
    start: { dateTime: invite.start, timeZone: invite.timeZone },
    end: { dateTime: invite.end, timeZone: invite.timeZone },
    ...(invite.recurrence.length ? { recurrence: invite.recurrence } : {}),
    attendees: invite.attendees.map((email) => ({ email })),
    extendedProperties: { private: { atelierDraft: marker(invite) } },
    ...(invite.meet
      ? { conferenceData: { createRequest: { requestId: marker(invite).slice(0, 32), conferenceSolutionKey: { type: 'hangoutsMeet' } } } }
      : {}),
  }
}

/** The one write a draft allows, for a host that checks writes before they cross the network. */
function write(draft) {
  const invite = parseInvite(draft)
  return { method: 'POST', path: EVENTS + '?sendUpdates=all&conferenceDataVersion=1', body: eventBody(invite) }
}

const at = (value) => Date.parse(value?.dateTime ?? '')

/** Whether the event Google holds is the approved invite. Google adds the organizer as a guest; that entry does not count. */
function same(event, invite) {
  if (!event || event.status === 'cancelled') return false
  const guests = (event.attendees ?? []).filter((a) => !(a.organizer || a.self) || invite.attendees.includes(String(a.email).toLowerCase()))
  const emails = [...new Set(guests.map((a) => String(a.email).toLowerCase()))].sort()
  const conference = !!(event.conferenceData?.entryPoints?.some((e) => e.entryPointType === 'video') || event.conferenceData?.createRequest)
  return (
    event.summary === invite.title &&
    (event.description ?? '') === invite.body &&
    (event.location ?? '') === invite.location &&
    at(event.start) === instant(invite.start, invite.timeZone) &&
    at(event.end) === instant(invite.end, invite.timeZone) &&
    (event.start?.timeZone ?? invite.timeZone) === invite.timeZone &&
    JSON.stringify(event.recurrence ?? []) === JSON.stringify(invite.recurrence) &&
    JSON.stringify(emails) === JSON.stringify(invite.attendees) &&
    conference === invite.meet &&
    event.extendedProperties?.private?.atelierDraft === marker(invite)
  )
}

function result(event, invite) {
  check(event && event.id === eventId(invite))
  // Someone deleted the event after delivery: Google keeps only a stub, still under this draft's id.
  if (event.status === 'cancelled') return { id: event.id, url: EVENT_LINK.test(event.htmlLink ?? '') ? event.htmlLink : CALENDAR }
  check(typeof event.htmlLink === 'string' && EVENT_LINK.test(event.htmlLink))
  check(event.extendedProperties?.private?.atelierDraft === marker(invite))
  return { id: event.id, url: event.htmlLink }
}

const missing = (error) => error?.status === 404 || error?.status === 410

/**
 * Outbox delivery contract version 1 (atelier-outbox CONTRACT.md). `request(path, method, body)` resolves paths against
 * https://www.googleapis.com/calendar/v3 with the chosen connection's token; without one, `connect` picks the connection
 * for `projectId` (and `draft.account`).
 */
async function execute(input, connect) {
  const { mode, draft, externalId, since } = input ?? {}
  check(['send', 'read', 'find'].includes(mode))
  const invite = parseInvite(draft)
  const id = eventId(invite)
  if (mode === 'read') check(externalId === id)
  if (mode === 'find') check(Number.isFinite(Date.parse(since)))
  let request = input.request
  if (typeof request !== 'function') {
    check(typeof connect === 'function')
    request = (await connect({ projectId: input.projectId, account: invite.account })).request
  }
  const get = () => request(EVENTS + '/' + id)
  if (mode === 'send') {
    const { method, path, body } = write(draft)
    try {
      return result(await request(path, method, body), invite)
    } catch (error) {
      // 409: an event with this draft's id exists, so this draft was delivered before. Report it instead of writing again.
      if (error?.status !== 409) throw error
      return result(await get(), invite)
    }
  }
  let event
  try {
    event = await get()
  } catch (error) {
    if (mode === 'find' && missing(error)) return null
    throw error
  }
  if (mode === 'find') {
    // Found by its id: this draft's write landed. `read` then compares it.
    return { ...result(event, invite), match: true }
  }
  return { ...result(event, invite), match: same(event, invite) }
}

module.exports = { ACTION, EVENTS, parseInvite, eventId, eventBody, write, same, execute, instant }
