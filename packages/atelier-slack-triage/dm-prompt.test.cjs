'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { dmPrompt } = require('./dm-prompt.cjs')

const source = {
  url: 'https://sample-team.slack.com/archives/D0SAMPLE1/p1780000001000001',
  key: 'slack:TABC:UME:D0SAMPLE1:1780000001.000001',
  channel: 'D0SAMPLE1', ts: '1780000001.000001', teamId: 'TABC', userId: 'UME',
}

test('a DM wake may propose a calendar invite through the one command it can call, without a reply', () => {
  const text = dmPrompt(source)
  // Metadata only: the message text is read at execution time.
  assert.ok(text.includes(JSON.stringify({ url: source.url, key: source.key, channel: source.channel, ts: source.ts, teamId: 'TABC', userId: 'UME' })))
  assert.match(text, /propose a calendar invite even if no reply is needed/)
  assert.match(text, /atelier-outbox\.agent\.propose/)
  assert.match(text, /action:"calendar\.invite", key, target, title, start, end, timeZone, attendees/)
  assert.match(text, /users\.info profile\.email/)
  assert.match(text, /note saying exactly what the owner should check/)
  assert.match(text, /Never send, react, approve, schedule, create an event/)
  // The reply rules stay as they were.
  assert.match(text, /category, risk\}/)
  assert.match(text, /收到，謝謝！/)
  assert.equal(text.match(/atelier-outbox\.agent\.propose/g).length, 1)
})
