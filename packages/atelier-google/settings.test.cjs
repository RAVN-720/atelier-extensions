'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { install, people, invite } = require('./fixture.cjs')

test('authorization: consent URL asks for identity and calendar events with PKCE and offline access', async (t) => {
  const h = install(t)
  const { url } = await h.commands.begin({ credential: 'client' })
  const u = new URL(url)
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  const q = Object.fromEntries(u.searchParams)
  assert.equal(q.client_id, 'sample-client.apps.example')
  assert.equal(q.redirect_uri, 'http://127.0.0.1:8765/')
  assert.equal(q.response_type, 'code')
  assert.equal(q.scope, 'openid email https://www.googleapis.com/auth/calendar.events')
  assert.equal(q.access_type, 'offline')
  assert.equal(q.prompt, 'consent')
  assert.equal(q.code_challenge_method, 'S256')
  const pending = h.secrets.get('pending.new')
  assert.equal(q.code_challenge, createHash('sha256').update(pending.verifier).digest('base64url'))
  assert.equal(q.state, pending.state)
  // The view sees the consent URL and expiry, never the verifier.
  const listed = await h.commands.list()
  assert.equal(listed.pending.url, url)
  assert.equal(JSON.stringify(listed).includes(pending.verifier), false)
})

test('authorization: a pasted redirect address finishes the connection; tokens never reach the view', async (t) => {
  const h = install(t)
  const { url } = await h.commands.begin({ credential: 'client' })
  const address = h.google.consent(url, people.mei)
  await assert.rejects(h.commands.finish({ address: 'not an address' }), /完整網址/)
  await assert.rejects(h.commands.finish({ address: address.replace(/state=[^&]+/, 'state=other') }), /另一次授權/)
  const done = await h.commands.finish({ address })
  assert.equal(done.email, 'mei@example.com')
  const [c] = await h.list()
  assert.deepEqual([c.email, c.projectId, c.state, c.capabilities, c.error], ['mei@example.com', 'one', 'ready', ['日曆活動'], null])
  assert.equal(c.pending, null)
  assert.equal(h.secrets.has('pending.new'), false)
  const grant = h.secrets.get('token.' + c.id)
  assert.match(grant.refreshToken, /^refresh-/)
  const text = JSON.stringify(await h.commands.list())
  assert.equal(text.includes(grant.refreshToken), false)
  assert.equal(/access-|refresh-/.test(text), false)
})

test('authorization: refusals and expiry end cleanly', async (t) => {
  const h = install(t)
  await assert.rejects(h.commands.begin({ credential: 'bad' }), /OAuth 用戶端 JSON/)
  assert.deepEqual(h.released, ['bad'])
  let { url } = await h.commands.begin({ credential: 'client' })
  await assert.rejects(h.commands.finish({ address: h.google.consent(url, people.mei, { denied: true }) }), /拒絕/)
  assert.equal(h.secrets.has('pending.new'), false)
  ;({ url } = await h.commands.begin({ credential: 'client' }))
  const address = h.google.consent(url, people.mei)
  h.secrets.get('pending.new').expiresAt = Date.now() - 1
  await assert.rejects(h.commands.finish({ address }), /15 分鐘/)
  ;({ url } = await h.commands.begin({ credential: 'client' }))
  await h.commands.cancel({})
  assert.equal((await h.commands.list()).pending, null)
  assert.deepEqual(await h.list(), [])
  h.view = false
  await assert.rejects(h.commands.list(), /設定 → Google/)
})

test('accounts: a connection stays pinned to its Google account', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const [{ id }] = await h.list()
  const before = h.secrets.get('token.' + id).refreshToken
  await assert.rejects(h.connect(people.kai, { id }), /另一個 Google 帳號（kai@example\.org）/)
  // The other account's grant goes back to Google at once; the connection keeps its own.
  assert.equal(h.google.revoked.length, 1)
  assert.equal(h.secrets.get('token.' + id).refreshToken, before)
  assert.equal((await h.list())[0].email, 'mei@example.com')
  await assert.rejects(h.connect(people.mei, { credential: 'global' }), /已經連線/)
  assert.equal(h.google.revoked.length, 2)
  // Re-authorizing the same account replaces the grant and revokes the old one.
  await h.connect(people.mei, { id })
  assert.notEqual(h.secrets.get('token.' + id).refreshToken, before)
  assert.ok(h.google.revoked.includes(before))
  await h.connect(people.kai, { credential: 'global' })
  assert.deepEqual((await h.list()).map((c) => [c.email, c.projectId, c.state]), [
    ['mei@example.com', 'one', 'ready'],
    ['kai@example.org', null, 'project'],
  ])
})

test('tokens: refresh on expiry, and a lapsed grant asks for re-authorization only when it happens', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const [{ id }] = await h.list()
  // Access tokens from the exchange are cached; drop them so the next call refreshes.
  h.google.access.clear()
  const sent = await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' })
  assert.match(sent.id, /^atelier[a-v0-9]+$/)
  assert.ok(h.google.calls.includes('POST https://oauth2.googleapis.com/token'))
  assert.equal((await h.list())[0].error, null)
  // Testing-mode grants lapse after 7 days: Google answers invalid_grant.
  h.google.access.clear()
  h.google.expireAll = true
  await assert.rejects(h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: sent.id }), /7 天/)
  const [lapsed] = await h.list()
  assert.equal(lapsed.state, 'reauth')
  assert.match(lapsed.error, /測試中的應用程式每 7 天失效一次/)
  await assert.rejects(h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: sent.id }), /重新授權/)
  h.google.expireAll = false
  await h.connect(people.mei, { id })
  const [back] = await h.list()
  assert.deepEqual([back.state, back.error], ['ready', null])
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: sent.id })).match, true)
})

test('tokens: another OAuth client needs a new authorization; an offline Google is not a lapsed grant', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const [{ id }] = await h.list()
  h.google.access.clear()
  h.google.offline = true
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /無法連上 Google/)
  assert.equal((await h.list())[0].state, 'ready')
  h.google.offline = false
  h.items.client.value = h.items.other.value
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /OAuth 用戶端已更換/)
  assert.equal((await h.list())[0].state, 'reauth')
  // Picking the other client starts the new authorization on the same connection.
  const { url } = await h.commands.begin({ id, credential: 'other' })
  assert.equal(new URL(url).searchParams.get('client_id'), 'other-client.apps.example')
  assert.equal(new URL(url).searchParams.get('login_hint'), 'mei@example.com')
  assert.ok((await h.list())[0].pending)
  await h.commands.finish({ id, address: h.google.consent(url, people.mei) })
  const [c] = await h.list()
  assert.deepEqual([c.state, c.credential.id], ['ready', 'other'])
  assert.deepEqual(h.released, ['client'])
})

test('projects: a connection moves to another project; removal revokes and forgets it', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const [{ id }] = await h.list()
  await assert.rejects(h.commands.configure({ id, projectId: 'gone' }), /選擇專案/)
  await h.commands.configure({ id, projectId: 'two' })
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /沒有連線的 Google 帳號/)
  assert.ok(await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'two' }))
  const grant = h.secrets.get('token.' + id).refreshToken
  await h.commands.disconnect({ id })
  assert.deepEqual(await h.list(), [])
  assert.equal(h.secrets.has('token.' + id), false)
  assert.ok(h.google.revoked.includes(grant))
  assert.deepEqual(h.released, ['client'])
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite({ title: 'Other' }), projectId: 'two' }), /沒有連線/)
})
