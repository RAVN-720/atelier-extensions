'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, people, invite } = require('./fixture.cjs')
const calendar = require('./calendar.cjs')

const since = () => new Date().toISOString()

test('invite: send creates one event with guests and sendUpdates=all; read compares it with the draft', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  assert.equal(h.outbox.contractVersion, 1)
  const sent = await h.outbox.execute({ mode: 'send', draft: invite({ location: 'Room 3' }), projectId: 'one' })
  assert.match(sent.url, /^https:\/\/www\.google\.com\/calendar\/event\?eid=/)
  const [event] = h.google.all()
  assert.equal(event.id, sent.id)
  assert.deepEqual(event.start, { dateTime: '2027-01-13T06:00:00.000Z', timeZone: 'Asia/Taipei' })
  assert.deepEqual(event.attendees.filter((a) => !a.self).map((a) => a.email), ['kai@example.org', 'lin@example.net'])
  assert.equal(event.description, 'Agenda: roadmap and staffing.')
  assert.equal(event.location, 'Room 3')
  const read = await h.outbox.execute({ mode: 'read', draft: invite({ location: 'Room 3' }), projectId: 'one', externalId: sent.id })
  assert.deepEqual(read, { ...sent, match: true })
  // Someone edits the event in Google: the receipt stays, the comparison fails.
  event.summary = 'Renamed'
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite({ location: 'Room 3' }), projectId: 'one', externalId: sent.id })).match, false)
  event.summary = 'Quarterly planning'
  event.attendees.push({ email: 'extra@example.com' })
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite({ location: 'Room 3' }), projectId: 'one', externalId: sent.id })).match, false)
  event.attendees.pop()
  event.status = 'cancelled'
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite({ location: 'Room 3' }), projectId: 'one', externalId: sent.id })).match, false)
  // A read names the draft's own event only.
  await assert.rejects(h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: sent.id }), /Invalid/)
})

test('invite: a lost send response is found by the draft id and never written twice', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const at = since()
  assert.equal(await h.outbox.execute({ mode: 'find', draft: invite(), projectId: 'one', since: at }), null)
  h.google.lose = true
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /無法連上 Google/)
  h.google.lose = false
  assert.equal(h.google.all().length, 1)
  const found = await h.outbox.execute({ mode: 'find', draft: invite(), projectId: 'one', since: at })
  assert.equal(found.match, true)
  assert.equal(found.id, h.google.all()[0].id)
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: found.id })).match, true)
  // Even a repeated send reports the existing event instead of creating another.
  assert.deepEqual(await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), { id: found.id, url: found.url })
  assert.equal(h.google.all().length, 1)
  // A draft with another key is another invite.
  await h.outbox.execute({ mode: 'send', draft: invite({ key: 'second' }), projectId: 'one' })
  assert.equal(h.google.all().length, 2)
  await assert.rejects(h.outbox.execute({ mode: 'find', draft: invite(), projectId: 'one' }), /Invalid/)
})

test('invite: monthly recurrence on the second Wednesday and a Meet link', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const draft = invite({ recurrence: 'FREQ=MONTHLY;BYDAY=2WE', meet: true })
  const sent = await h.outbox.execute({ mode: 'send', draft, projectId: 'one' })
  const [event] = h.google.all()
  assert.deepEqual(event.recurrence, ['RRULE:FREQ=MONTHLY;BYDAY=2WE'])
  assert.equal(event.conferenceData.entryPoints[0].entryPointType, 'video')
  assert.equal((await h.outbox.execute({ mode: 'read', draft, projectId: 'one', externalId: sent.id })).match, true)
  const plain = invite({ recurrence: ['RRULE:FREQ=MONTHLY;BYDAY=2WE'] })
  assert.notEqual(calendar.eventId(calendar.parseInvite(plain)), sent.id)
  assert.equal(calendar.write(draft).path, '/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1')
  assert.equal(calendar.write(draft).body.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet')
})

test('invite: the connection comes from the draft project, narrowed by account', async (t) => {
  const h = install(t)
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /沒有連線的 Google 帳號/)
  await h.connect(people.mei)
  await h.connect(people.kai, { credential: 'global' })
  const [, kai] = await h.list()
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'two' }), /沒有連線/)
  await h.commands.configure({ id: kai.id, projectId: 'one' })
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /多個 Google 帳號/)
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite({ account: 'ann@example.com' }), projectId: 'one' }), /沒有連線 ann@example\.com/)
  await h.outbox.execute({ mode: 'send', draft: invite({ account: 'Kai@Example.org' }), projectId: 'one' })
  assert.deepEqual([...h.google.events.keys()], [people.kai.sub])
  assert.equal(h.google.calls.filter((c) => c.startsWith('POST https://www.googleapis.com')).length, 1)
  const { connection, request } = h.outbox.connect({ projectId: 'one', account: 'mei@example.com' })
  assert.equal(connection.email, 'mei@example.com')
  await assert.rejects(request('/calendars/other/events'), /Invalid Google path/)
  await assert.rejects(request('/calendars/primary/events/../../users'), /Invalid Google path/)
})

test('invite: a host-supplied request is used as is, and the write matches write(draft)', async (t) => {
  const h = install(t)
  const writes = []
  const stored = new Map()
  const request = async (path, method = 'GET', body) => {
    if (method === 'POST') {
      writes.push({ method, path, body })
      const event = { ...body, htmlLink: 'https://www.google.com/calendar/event?eid=x', start: { dateTime: '2027-01-13T14:00:00+08:00', timeZone: 'Asia/Taipei' }, end: { dateTime: '2027-01-13T15:00:00+08:00', timeZone: 'Asia/Taipei' } }
      stored.set(body.id, event)
      return event
    }
    const event = stored.get(path.split('/').pop())
    if (!event) throw Object.assign(new Error('provider'), { status: 404 })
    return event
  }
  const sent = await h.outbox.execute({ mode: 'send', draft: invite(), request })
  assert.deepEqual(writes, [h.outbox.write(invite())])
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite(), request, externalId: sent.id })).match, true)
  assert.equal(h.google.calls.length, 0)
})

test('invite: drafts are validated before anything is sent', async (t) => {
  const bad = [
    { action: 'calendar.event' },
    { title: ' ' },
    { attendees: [] },
    { attendees: ['not-an-address'] },
    { timeZone: 'Mars/Base' },
    { end: '2027-01-13T13:00' },
    { start: '2027-02-30T10:00' },
    { recurrence: ['RRULE:FREQ=DAILY\r\nATTENDEE:x'] },
    { meet: 'yes' },
    { target: 'https://evil.example/' },
  ]
  for (const fields of bad) assert.throws(() => calendar.parseInvite(invite(fields)), /Invalid/, JSON.stringify(fields))
  const parsed = calendar.parseInvite(invite({ attendees: ['Lin@Example.net', { email: 'kai@example.org' }, 'lin@example.net'], account: 'Mei@Example.com' }))
  assert.deepEqual(parsed.attendees, ['kai@example.org', 'lin@example.net'])
  assert.equal(parsed.account, 'mei@example.com')
  // Wall-clock times follow the zone's daylight saving rules.
  assert.equal(new Date(calendar.instant('2027-07-14T09:00:00', 'America/New_York')).toISOString(), '2027-07-14T13:00:00.000Z')
  assert.equal(new Date(calendar.instant('2027-01-13T09:00:00', 'America/New_York')).toISOString(), '2027-01-13T14:00:00.000Z')
})
