'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, people, invite, EVENTS } = require('./fixture.cjs')

test('connect-account: one press adds the account with the vault item project; no grant is stored in the package', async (t) => {
  const h = install(t)
  const done = await h.connectAccount(people.mei, { projectId: 'two' })
  assert.equal(done.email, 'mei@example.com')
  const [c] = await h.list()
  assert.deepEqual([c.kind, c.email, c.projectId, c.state, c.capabilities, c.error, c.pending], ['account', 'mei@example.com', 'two', 'ready', ['日曆活動'], null, null])
  assert.equal(c.credential.name, 'Google · mei@example.com')
  assert.equal(done.id, c.id)
  assert.deepEqual([...h.secrets.keys()], [])
  // A global vault item leaves the project to choose.
  await h.connectAccount(people.kai)
  assert.deepEqual((await h.list()).map((x) => [x.email, x.projectId, x.state]), [
    ['mei@example.com', 'two', 'ready'],
    ['kai@example.org', null, 'project'],
  ])
})

test('connect-account: the same account connects once; reconnecting is pinned to the connection account', async (t) => {
  const h = install(t)
  const first = await h.connectAccount(people.mei, { projectId: 'one' })
  await h.commands.configure({ id: first.id, projectId: 'two' })
  // Atelier answers with the same grant id, so a second press refreshes the same connection.
  const again = await h.connectAccount(people.mei)
  assert.equal(again.id, first.id)
  assert.deepEqual((await h.list()).map((c) => [c.id, c.projectId]), [[first.id, 'two']])
  assert.deepEqual(h.released, [])
  // 重新連接 with another account is refused, and that account goes back to Atelier.
  await assert.rejects(h.connectAccount(people.kai, { id: first.id }), /另一個 Google 帳號（kai@example\.org）/)
  assert.deepEqual(h.released, ['grant-1002'])
  assert.equal((await h.list()).length, 1)
  await h.connectAccount(people.mei, { id: first.id })
  assert.equal((await h.list())[0].state, 'ready')
  // A legacy authorization cannot add the account a second time.
  h.view = true
  await assert.rejects(h.connect(people.mei), /已經連線/)
  // The paste flow does not run on an account connection.
  await assert.rejects(h.commands.begin({ id: first.id, credential: 'client' }), /重新連接/)
})

test('invites: an account connection sends with broker tokens, retrying once with a fresh token after 401', async (t) => {
  const h = install(t)
  await h.connectAccount(people.mei, { projectId: 'one' })
  const sent = await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' })
  assert.match(sent.id, /^atelier[a-v0-9]+$/)
  assert.equal(h.google.all()[0].organizer.email, 'mei@example.com')
  assert.deepEqual(h.broker.calls.map(([, fresh]) => fresh), [false])
  assert.equal(h.google.calls.some((c) => c.includes('oauth2.googleapis.com')), false)
  // Google drops the access token: the package asks Atelier for a fresh one and tries again.
  h.google.access.clear()
  assert.equal((await h.outbox.execute({ mode: 'read', draft: invite(), projectId: 'one', externalId: sent.id })).match, true)
  assert.deepEqual(h.broker.calls.map(([, fresh]) => fresh), [false, true])
})

test('re-auth: a refused grant shows 重新連接 and blocks invites until the same account connects again', async (t) => {
  const h = install(t)
  const { id } = await h.connectAccount(people.mei, { projectId: 'one' })
  h.broker.grants.get('grant-1001').status = 'reauth'
  const [lapsed] = await h.list()
  assert.deepEqual([lapsed.state, lapsed.error], ['reauth', 'Google 授權已失效，請重新連接。'])
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /重新連接/)
  await h.connectAccount(people.mei, { id })
  const [back] = await h.list()
  assert.deepEqual([back.state, back.error], ['ready', null])
  assert.ok(await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }))
  // A token refusal found while sending marks the connection too.
  h.broker.fail = 'oauth_reauth'
  h.google.access.clear()
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite({ title: 'Other' }), projectId: 'one' }), /重新連接/)
  assert.equal((await h.list())[0].state, 'reauth')
  // Offline is no lapsed grant.
  h.broker.fail = 'oauth_offline'
  await h.connectAccount(people.mei, { id })
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite({ title: 'Third' }), projectId: 'one' }), /無法連上 Google/)
  assert.equal((await h.list())[0].state, 'ready')
})

test('re-auth: a connection without the calendar scope asks to reconnect the same account', async (t) => {
  const h = install(t)
  const { id } = await h.connectAccount(people.mei, { projectId: 'one', scopes: [] })
  const [c] = await h.list()
  assert.deepEqual([c.state, c.capabilities], ['reauth', []])
  assert.match(c.error, /缺少日曆權限/)
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /缺少日曆權限/)
  await h.connectAccount(people.mei, { id, scopes: [EVENTS] })
  assert.equal((await h.list())[0].state, 'ready')
})

test('migration: a connection made with an OAuth client keeps working, and moves onto the account when it connects', async (t) => {
  const h = install(t)
  await h.connect(people.mei)
  const [legacy] = await h.list()
  assert.equal(legacy.kind, 'client')
  await h.commands.configure({ id: legacy.id, projectId: 'two' })
  const refresh = h.secrets.get('token.' + legacy.id).refreshToken
  assert.ok(await h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'two' }))
  assert.deepEqual(h.broker.calls, [])
  // 重新連接 on the old connection: same id and project, Atelier's grant, the old grant revoked and its client released.
  await h.connectAccount(people.mei, { id: legacy.id })
  const [moved] = await h.list()
  assert.deepEqual([moved.id, moved.kind, moved.projectId, moved.state], [legacy.id, 'account', 'two', 'ready'])
  assert.ok(h.google.revoked.includes(refresh))
  assert.equal(h.secrets.has('token.' + legacy.id), false)
  assert.deepEqual(h.released, ['client'])
  assert.ok(await h.outbox.execute({ mode: 'send', draft: invite({ title: 'After' }), projectId: 'two' }))
  assert.equal(h.broker.calls.length, 1)
})

test('migration: connecting an account that an old connection already holds takes that connection over', async (t) => {
  const h = install(t)
  await h.connect(people.kai, { credential: 'global' })
  const [legacy] = await h.list()
  const done = await h.connectAccount(people.kai)
  assert.equal(done.id, legacy.id)
  assert.deepEqual((await h.list()).map((c) => [c.id, c.kind]), [[legacy.id, 'account']])
})

test('removal: an account connection goes back to Atelier, which revokes it; the package revokes nothing itself', async (t) => {
  const h = install(t)
  const { id } = await h.connectAccount(people.mei, { projectId: 'one' })
  await h.commands.disconnect({ id })
  assert.deepEqual(await h.list(), [])
  assert.deepEqual(h.released, ['grant-1001'])
  assert.deepEqual(h.google.revoked, [])
  await assert.rejects(h.outbox.execute({ mode: 'send', draft: invite(), projectId: 'one' }), /沒有連線/)
})

test('the view connects through Atelier with one press and reconnects pinned to the account', async (t) => {
  const { JSDOM } = require('jsdom')
  const fs = require('node:fs')
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  let hostState
  const subscribers = new Set()
  // The view's i18n and the app both listen; a late listener gets the current state, as the host does.
  const activateView = (next) => {
    hostState = next
    for (const receive of subscribers) receive(next)
  }
  const calls = [], plain = (value) => JSON.parse(JSON.stringify(value))
  const connection = { id: 'c1', kind: 'account', email: 'mei@example.com', projectId: 'one', credential: { id: 'grant-1001', name: 'Google · mei@example.com', projectName: null },
    capabilities: ['日曆活動'], state: 'reauth', error: 'Google 授權已失效，請重新連接。', pending: null }
  const state = { projects: [{ id: 'one', name: 'One' }], connections: [], pending: null }
  w.setInterval = () => 1
  w.atelierView = {
    onState(fn) {
      subscribers.add(fn)
      if (hostState) fn(hostState)
      return () => subscribers.delete(fn)
    },
    openExternal: () => assert.fail('the account flow opens no page itself'),
    requestHost: async (name, value) => (calls.push([name, plain(value)]), { id: 'grant-1001', provider: 'google', account: 'mei@example.com', scopes: [EVENTS] }),
    call: async (name, args) => {
      const op = name.split('.')[1]
      calls.push([op, plain(args)])
      if (op === 'link') {
        state.connections = [connection]
        return { id: 'c1', email: 'mei@example.com' }
      }
      if (op === 'list') return plain(state)
      return { ok: true }
    },
  }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const settle = () => new Promise((r) => setTimeout(r, 20))
  const button = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === text)
  activateView({ active: true })
  for (let i = 0; i < 100 && !button('連接 Google 帳號'); i++) await settle()
  assert.equal(button('連接 Google 帳號').dataset.variant, 'primary')
  // A host language change relabels the page in place.
  activateView({ active: true, locale: 'en' })
  for (let i = 0; i < 100 && !button('Connect Google account'); i++) await settle()
  assert.ok(button('Connect Google account'))
  activateView({ active: true, locale: 'zh-TW' })
  for (let i = 0; i < 100 && !button('連接 Google 帳號'); i++) await settle()
  assert.ok(w.document.querySelector('[data-part=advanced]:not([open])'))
  button('連接 Google 帳號').click()
  for (let i = 0; i < 100 && !button('重新連接'); i++) await settle()
  // The new connection opens; its 重新連接 is the primary action while the grant is refused.
  assert.match(w.document.querySelector('h1').textContent, /mei@example\.com/)
  assert.equal(button('重新連接').dataset.variant, 'primary')
  assert.equal(w.document.querySelector('[data-part=advanced]'), null)
  const project = w.document.querySelector('input[type=checkbox]')
  activateView({ active: true, locale: 'en' })
  for (let i = 0; i < 100 && !button('Reconnect'); i++) await settle()
  assert.match(w.document.body.textContent, /Calendar events/)
  assert.equal(project.value, 'one')
  assert.equal(project.checked, true)
  assert.equal(w.document.querySelector('input[type=checkbox]'), project)
  activateView({ active: true, locale: 'zh-TW' })
  for (let i = 0; i < 100 && !button('重新連接'); i++) await settle()
  button('重新連接').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => op !== 'list'), [
    ['connect-account', { provider: 'google', title: '連接 Google 帳號' }],
    ['link', { credential: 'grant-1001' }],
    ['connect-account', { provider: 'google', title: '連接 Google 帳號', account: 'mei@example.com' }],
    ['link', { id: 'c1', credential: 'grant-1001' }],
  ])
})

test('projects are independent per account, including revocation and disambiguation', async t => {
  const h = install(t)
  const { id } = await h.connectAccount(people.mei)
  await h.commands.configure({ id, projectIds: ['one', 'two', 'one'] })
  const [row] = await h.list()
  assert.deepEqual(row.projectIds, ['one', 'two'])
  await assert.rejects(h.commands.configure({ id, projectIds: ['one', 'unknown'] }), /選擇專案/)
  const old = h.outbox.connect({ projectId: 'two' })
  assert.equal(old.connection.id, id)
  assert.equal(h.outbox.connect({ projectId: 'one' }).connection.id, id)
  await h.connectAccount(people.kai, { projectId: 'two' })
  assert.throws(() => h.outbox.connect({ projectId: 'two' }), /多個 Google 帳號/)
  assert.equal(h.outbox.connect({ projectId: 'two', account: row.email }).connection.id, id)
  await h.commands.configure({ id, projectIds: [] })
  assert.equal((await h.list())[0].state, 'project')
  assert.throws(() => h.outbox.connect({ projectId: 'one' }), /沒有連線/)
  await assert.rejects(old.request('/calendars/primary/events'), /沒有連線/)
  assert.equal(h.outbox.connect({ projectId: 'two' }).connection.email, 'kai@example.org')
})
