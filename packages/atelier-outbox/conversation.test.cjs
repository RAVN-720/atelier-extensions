'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')

// Two people in one fictional workspace: the DM's recipient, and a colleague whose account Slack 同步 also shares.
const host = 'north-notes.slack.com'
const owner = { token: 'owner-token', teamId: 'TNORTH', userId: 'UOWNER1', bot: false }
const colleague = { token: 'colleague-token', teamId: 'TNORTH', userId: 'UCOLL01', bot: false }
const dmChannel = 'D0SAMPLE1', channel = 'C0SAMPLE1'
const ts = n => '1700000000.' + String(n).padStart(6, '0')
const link = (id, n, thread) => 'https://' + host + '/archives/' + id + '/p' + ts(n).replace('.', '') + (thread ? '?thread_ts=' + ts(thread) + '&cid=' + id : '')
const dmKey = n => 'slack-dm-' + createHash('sha256').update([owner.teamId, owner.userId, dmChannel, ts(n)].join(':')).digest('hex')

function fixture(t) {
  const reader = { id: 'atelier-slack-triage', name: 'Slack 同步' }
  const vault = { owner: owner.token, colleague: colleague.token }
  let shared = [{ id: 'colleague', sharedBy: reader }, { id: 'owner', sharedBy: reader }]
  const credentials = {
    list: () => shared.map(item => ({ ...item, name: item.id, available: true })), release() {},
    describe: id => ({ id, name: id }), read: async id => { if (!vault[id]) throw Error('gone'); return vault[id] }
  }
  const secrets = { read: async () => undefined, remove() {}, write: async () => assert.fail('no tokens stored') }
  const calls = [], errors = {}
  // Conversations each account can read: the DM only the owner's.
  const history = {
    [dmChannel]: [
      { type: 'message', ts: ts(1), user: 'UOWNER1', text: '我週五會晚到' },
      { type: 'message', ts: ts(2), user: 'UMIYA01', text: '沒問題 <@UOWNER1>，*議程* 在 <https://example.org/a|這裡>', user_profile: { display_name: 'Miya' } },
      { type: 'message', ts: ts(3), subtype: 'channel_join', user: 'UMIYA01', text: 'joined' },
      { type: 'message', ts: ts(4), user: 'UMIYA01', text: '有問題再跟我說', user_profile: { display_name: 'Miya' } },
      { type: 'message', ts: ts(5), user: 'UMIYA01', text: '對了還有一件事', user_profile: { display_name: 'Miya' } }
    ],
    [channel]: [
      { type: 'message', ts: ts(10), user: 'UCOLL01', text: 'Release today?', reply_count: 2, thread_ts: ts(10) },
      { type: 'message', ts: ts(11), user: 'UMIYA01', text: 'Waiting on QA', thread_ts: ts(10) },
      { type: 'message', ts: ts(12), user: 'UOWNER1', text: 'I will check', thread_ts: ts(10) }
    ]
  }
  const members = { [dmChannel]: ['owner-token'], [channel]: ['owner-token', 'colleague-token'] }
  const fetch = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.method, 'POST')
    const method = url.slice('https://slack.com/api/'.length)
    const token = options.headers.Authorization.replace('Bearer ', '')
    const args = Object.fromEntries(new URLSearchParams(options.body))
    calls.push({ method, token, args })
    assert.ok(!['chat.postMessage', 'chat.update', 'chat.delete'].includes(method), 'reads only')
    const account = [owner, colleague].find(a => a.token === token)
    if (!account) return Response.json({ ok: false, error: 'invalid_auth' })
    if (errors[method]) return errors[method] === 'http' ? new Response('', { status: 503 }) : Response.json({ ok: false, error: errors[method] })
    if (method === 'auth.test') return Response.json({ ok: true, url: 'https://' + host + '/', team_id: account.teamId, user_id: account.userId },
      { headers: { 'x-oauth-scopes': 'im:history,chat:write' } })
    if (!members[args.channel]?.includes(token)) return Response.json({ ok: false, error: 'channel_not_found' })
    if (method === 'conversations.info') return Response.json({ ok: true, channel: args.channel.startsWith('D') ? { id: args.channel, is_im: true, user: 'UMIYA01' } : { id: args.channel } })
    if (method === 'users.info') return Response.json({ ok: false, error: 'missing_scope' })
    const all = history[args.channel]
    if (method === 'conversations.history') {
      const kept = all.filter(m => (args.latest ? (args.inclusive === 'true' ? m.ts <= args.latest : m.ts < args.latest) : true) &&
        (args.oldest ? (args.inclusive === 'true' ? m.ts >= args.oldest : m.ts > args.oldest) : true)).reverse()
      return Response.json({ ok: true, messages: kept.slice(0, Number(args.limit)), has_more: kept.length > Number(args.limit) })
    }
    if (method === 'conversations.replies') return Response.json({ ok: true, messages: all.filter(m => m.ts === args.ts || m.thread_ts === args.ts) })
    assert.fail('Unexpected Slack method ' + method)
  }
  t.mock.method(globalThis, 'fetch', fetch)
  let origin = null, person = true
  const core = {
    list: () => [{ id: 'core-1', projectId: 'example', action: 'slack.post', target: link(channel, 12, 10), state: 'pending', revision: 1 }],
    messages: () => ({ items: [{ projectId: 'example', url: link(channel, 11, 10) }], pending: false }),
    names: () => ({ names: { [host + '/UCOLL01']: 'Ken' }, pending: false })
  }
  const commands = {}, clean = []
  const context = {
    id: 'atelier-outbox', features: { register() {} }, timeZone: () => 'UTC', onDispose: fn => clean.push(fn),
    commands: { ValidationError: class extends Error { constructor(message, code) { super(message); this.code = code } }, register: (name, fn) => commands[name] = fn },
    workspace: {
      openStore: () => new DatabaseSync(':memory:'), fromOwnView: () => person, currentTask: () => origin, verify() {}, secrets, credentials,
      intake: { projects: () => [{ id: 'example', name: 'Example', workflows: [] }], tracked: () => true, current: () => true },
      resume: async () => {}, taskOutbox: core
    }
  }
  t.after(() => clean.reverse().forEach(fn => fn()))
  require('./index.cjs').activate(context)
  const call = (name, input) => commands['atelier-outbox.' + name](input)
  async function propose(draft, proof) {
    origin = { project: 'Example', projectId: 'example', task: 'Example', taskId: 'task-' + draft.key, conversationId: 'chat', ...(proof ? { intakeProposal: proof } : {}) }
    person = false
    const item = await call('agent.propose', draft)
    person = true
    return item
  }
  return {
    call, calls, errors, propose, setShared: list => { shared = list }, asOutsider: () => { person = false },
    async dm(n = 4) {
      const target = link(dmChannel, n)
      return propose({ key: dmKey(n), service: 'Slack', recipient: 'Slack 私訊', title: '回覆私訊', target, body: '好喔謝謝你', category: 'thanks', risk: 'low' },
        { packageId: 'atelier-slack-triage', key: dmKey(n), target })
    }
  }
}

test('a DM reads with the recipient’s account only, up to the message answered, with names and the owner marked', async t => {
  const f = fixture(t)
  const item = await f.dm(4)
  const talk = await f.call('conversation', { origin: 'outbox', id: item.id })
  assert.equal(talk.kind, 'dm')
  assert.deepEqual(talk.peers, ['UMIYA01'])
  assert.equal(talk.people.UMIYA01, 'Miya')
  assert.equal(talk.owner, 'UOWNER1')
  assert.equal(talk.target, ts(4))
  // A join is not a message; the later message shows after the one answered.
  assert.deepEqual(talk.messages.map(m => [m.ts, m.mine]), [[ts(1), true], [ts(2), false], [ts(4), false], [ts(5), false]])
  assert.equal(talk.messages[1].text, '沒問題 <@UOWNER1>，*議程* 在 <https://example.org/a|這裡>')
  // The colleague's shared account is checked first but is not the DM's recipient, so it never reads the DM.
  assert.ok(!f.calls.some(c => c.token === colleague.token && c.method.startsWith('conversations.')))
  assert.ok(f.calls.some(c => c.token === colleague.token && c.method === 'auth.test'))
  // Paging back reads before the first message shown.
  const earlier = await f.call('conversation', { origin: 'outbox', id: item.id, before: ts(1) })
  assert.deepEqual(earlier.messages, [])
  const page = f.calls.filter(c => c.method === 'conversations.history').at(-1)
  assert.equal(page.args.latest, ts(1))
  assert.equal(page.args.inclusive, 'false')
})

test('only the view reads, and only conversations the page lists', async t => {
  const f = fixture(t)
  const item = await f.dm(4)
  const other = await f.propose({ key: 'case', service: 'Desk', recipient: 'Desk', title: 'Case', target: 'https://example.org/case/1', body: 'Hi' })
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: 'missing' }), /找不到這段對話/)
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: other.id }), /找不到這段對話/)
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id, before: 'latest' }), /找不到這段對話/)
  await assert.rejects(f.call('conversation', { origin: 'core', id: 'core-2' }), /找不到這段對話/)
  await assert.rejects(f.call('conversation', { origin: 'message', id: link(channel, 12, 10) }), /找不到這段對話/)
  f.asOutsider()
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), /請從訊息匣操作/)
  assert.ok(!f.calls.some(c => c.method.startsWith('conversations.')))
})

test('a channel draft or a handled message shows its thread, root first, with the host’s names filling in', async t => {
  const f = fixture(t)
  const talk = await f.call('conversation', { origin: 'core', id: 'core-1' })
  assert.equal(talk.kind, 'channel')
  assert.equal(talk.threaded, true)
  assert.deepEqual(talk.messages.map(m => m.ts), [ts(10), ts(11), ts(12)])
  assert.equal(talk.messages[0].replies, 2)
  // users.info is missing its scope; the host knows Ken.
  assert.equal(talk.people.UCOLL01, 'Ken')
  const message = await f.call('conversation', { origin: 'message', id: link(channel, 11, 10) })
  assert.equal(message.target, ts(11))
  assert.equal(message.root, ts(10))
})

test('no account that can read, a missing scope and Slack being down each say so with a code for the page', async t => {
  const f = fixture(t)
  const item = await f.dm(4)
  f.setShared([{ id: 'colleague', sharedBy: { id: 'atelier-slack-triage', name: 'Slack 同步' } }])
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), e => e.code === 'slack_account_missing' && /沒有能讀取/.test(e.message))
  // Another package's item is never sent to Slack.
  f.setShared([{ id: 'owner', sharedBy: { id: 'atelier-notes', name: 'Notes' } }])
  const before = f.calls.length
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), e => e.code === 'slack_account_missing')
  assert.equal(f.calls.length, before)
  f.setShared([{ id: 'owner', sharedBy: { id: 'atelier-slack-triage', name: 'Slack 同步' } }])
  f.errors['conversations.history'] = 'missing_scope'
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), e => e.code === 'slack_account_missing' && /權限/.test(e.message))
  f.errors['conversations.history'] = 'ratelimited'
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), e => e.code === 'slack_unavailable')
  f.errors['conversations.history'] = 'http'
  await assert.rejects(f.call('conversation', { origin: 'outbox', id: item.id }), e => e.code === 'slack_unavailable' && /再試一次/.test(e.message))
  delete f.errors['conversations.history']
  assert.equal((await f.call('conversation', { origin: 'outbox', id: item.id })).messages.length, 4)
})

test('the account connected in 直接送出設定 reads before any shared one', async t => {
  const f = fixture(t)
  const item = await f.dm(4)
  await f.call('connect', { projectId: 'example', service: 'Slack', workspace: host, credential: 'owner' })
  f.setShared([])
  const start = f.calls.length
  const talk = await f.call('conversation', { origin: 'outbox', id: item.id })
  assert.equal(talk.messages.length, 4)
  assert.ok(f.calls.slice(start).every(c => c.token === owner.token))
})
