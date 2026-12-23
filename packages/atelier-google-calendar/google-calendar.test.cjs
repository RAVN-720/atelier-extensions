'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { test } = require('node:test')
const manifest = require('./package.json')
const { activate } = require(manifest.main)

const clientFixture = { installed: { client_id: 'fixture-client', client_secret: 'fixture-client-secret' } }
const date = '2026-11-07'
const CALENDAR_LIST = 'users/me/calendarList'
const scopes = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.app.created',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
]
const minuteOfDay = value => new Date(value).getHours() * 60 + new Date(value).getMinutes()
const instantAt = (value, minute) => {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 0, minute).getTime()
}
const localDate = value => {
  const date = new Date(value)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}
const time = { instantAt, minuteOfDay, localDate, addDays: (value, days) => localDate(instantAt(value, days * 1440)),
  isTimeboxDate: value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && localDate(instantAt(value, 0)) === value }
const json = (body, status = 200) => Response.json(body, { status })
const ciphertext = text => 'fixture-encrypted:' + Buffer.from(text).toString('base64')

function fixture(t, receive, { files = new Map(), configured = true, connected = false, state = {}, tokenScopes = scopes } = {}) {
  const secrets = [], requests = []
  const storage = {
    displayPath: key => `/fake-data/google-calendar/${key}`,
    exists: key => files.has(key),
    read(key) {
      if (!files.has(key)) throw new Error('Missing fixture artifact')
      return files.get(key)
    },
    write(key, text) { files.set(key, text) },
    remove(key) { files.delete(key) },
    vault: {
      async encrypt(text) { secrets.push('encrypt'); return ciphertext(text) },
      async decrypt(text) {
        secrets.push('decrypt')
        assert.match(text, /^fixture-encrypted:/)
        return Buffer.from(text.split(':')[1], 'base64').toString()
      }
    }
  }
  if (configured && !files.has('client.json')) files.set('client.json', JSON.stringify(clientFixture))
  if (connected) {
    files.set('token.enc.json', ciphertext(JSON.stringify({ version: 1, clientId: 'fixture-client', refreshToken: 'fixture-refresh',
      scopes: tokenScopes, calendarId: 'managed@group.test', connectedAt: 1 })))
    files.set('state.json', JSON.stringify({ calendarId: 'managed@group.test', connectedAt: 1, ...state }))
  }

  let provider, dispose
  const commands = {}, released = []
  // Atelier's OAuth broker: one grant per Google account; the package sees handles and access tokens only.
  const broker = { grants: new Map(), calls: [], fail: null, view: true }
  const brokerView = id => {
    const grant = broker.grants.get(id)
    if (!grant) return null
    return { id, provider: 'google', account: grant.account, scopes: [...grant.scopes], status: grant.status,
      missingScopes: [...scopes, require('./operations.cjs').scope].filter(scope => !grant.scopes.includes(scope)) }
  }
  assert.equal(manifest.engines.atelier, '^1.36.0')
  activate({ id: manifest.name, workspace: {
    fromOwnView: () => broker.view,
    credentials: {
      release: id => released.push(id),
      describe: id => brokerView(id) && { id, available: true, scope: 'global' }
    },
    currentTask: () => ({ task: 'Review', project: 'Example', projectId: 'one', taskId: 't1' }),
    verify: () => {},
    resume: async () => {},
    openStore: () => new (require('node:sqlite').DatabaseSync)(':memory:'),
    oauth: {
      connection: brokerView,
      list: () => [...broker.grants.keys()].map(brokerView),
      async accessToken(id, options) {
        broker.calls.push([id, !!options?.fresh])
        const failure = code => Object.assign(new Error(code), { code })
        if (broker.fail) throw failure(broker.fail)
        const grant = brokerView(id)
        if (!grant) throw failure('credential_not_granted')
        if (grant.status === 'reauth') throw failure('oauth_reauth')
        if (grant.missingScopes.some(scope => !options?.requiredScopes || options.requiredScopes.includes(scope))) throw failure('oauth_scope_missing')
        const token = broker.grants.get(id).token
        return { token: options?.fresh ? token + '-fresh' : token, expiresAt: Date.now() + 3600_000, provider: 'google', account: grant.account, scopes: grant.scopes }
      }
    }
  }, commands: {
    register(name, run) { commands[name.split('.').at(-1)] = run },
    ValidationError: class extends Error {}
  }, calendars: {
    time,
    storage(id) { assert.equal(id, 'google'); return storage },
    registerProvider(id, implementation) {
      assert.deepEqual(manifest.contributes.calendarProviders, [id])
      assert.equal(id, 'google')
      assert.equal(provider, undefined)
      provider = implementation
    }
  }, onDispose(callback) { dispose = callback } })
  assert.ok(provider)
  assert.equal(typeof dispose, 'function')
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    const request = { url, path: url.pathname, method: init.method, headers: init.headers, body: init.body }
    requests.push(request)
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    assert.ok(['oauth2.googleapis.com', 'www.googleapis.com'].includes(url.hostname))
    return receive(request)
  })
  /** The person connects `account` in Atelier's dialog; the same account always comes back as the same grant id. */
  const connectAccount = (account, { grantScopes = [...scopes, require('./operations.cjs').scope] } = {}) => {
    const name = account.split('@')[0].toLowerCase()
    const id = 'grant-' + name
    broker.grants.set(id, { account, scopes: [...grantScopes], status: 'ok', token: 'broker-' + name })
    return commands.link({ credential: id })
  }
  return { provider, dispose, files, secrets, requests, vault: storage.vault, commands, broker, released, connectAccount }
}

const unexpected = request => { assert.fail(`Unexpected request: ${request.method} ${request.path}`) }
const refresh = (token = 'fixture-access') => json({ access_token: token, expires_in: 3600 })
const event = (id, start, end, extra = {}) => ({ id, start: { dateTime: new Date(instantAt(date, start)).toISOString() },
  end: { dateTime: new Date(instantAt(date, end)).toISOString() }, ...extra })
const token = (extra = {}) => ({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', scope: scopes.join(' '), ...extra })

test('PKCE binds the pasted redirect and stores a verified grant through host artifacts', async t => {
  const f = fixture(t, request => {
    if (request.path.endsWith('/calendarList')) return json({ items: [{ primary: true, id: 'mei@example.com' }] })
    if (request.path === '/token') {
      const body = new URLSearchParams(request.body)
      assert.equal(body.get('code'), 'fixture-code')
      assert.equal(body.get('grant_type'), 'authorization_code')
      assert.equal(body.get('client_secret'), clientFixture.installed.client_secret)
      const pending = JSON.parse(f.files.get('pending.json'))
      assert.equal(body.get('code_verifier'), pending.codeVerifier)
      return json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', scope: scopes.join(' ') })
    }
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') {
      assert.equal(JSON.parse(request.body).summary, 'Atelier 時間盒')
      return json({ id: 'managed@group.test' })
    }
    return unexpected(request)
  }, { configured: false })
  assert.deepEqual(await f.provider.listSources(), { state: 'not_configured', error: null, calendars: [] })
  assert.throws(() => f.provider.startAuth(), /\/fake-data\/google-calendar\/client\.json/)
  f.files.set('client.json', JSON.stringify({ web: clientFixture.installed }))
  assert.equal(f.provider.status().clientConfigured, false)
  f.files.set('client.json', JSON.stringify(clientFixture.installed))
  assert.equal((await f.provider.listSources()).state, 'disconnected')
  assert.throws(() => f.provider.startAuth({ redirectUri: 'https://example.test/' }), /loopback/)

  const auth = f.provider.startAuth()
  const page = new URL(auth.url)
  const pending = JSON.parse(f.files.get('pending.json'))
  assert.equal(page.origin, 'https://accounts.google.com')
  assert.equal(page.searchParams.get('state'), pending.state)
  assert.equal(page.searchParams.get('code_challenge'), createHash('sha256').update(pending.codeVerifier).digest('base64url'))
  assert.equal(page.searchParams.get('code_challenge_method'), 'S256')
  await assert.rejects(f.provider.connect({ code: `${auth.redirectUri}?code=fixture-code&state=wrong` }), /state/)
  assert.equal(f.requests.length, 0)

  const status = await f.provider.connect({ code: `${auth.redirectUri}?code=fixture-code&state=${pending.state}` })
  assert.equal(status.connected, true)
  assert.equal(status.calendarId, 'managed@group.test')
  assert.equal(f.files.has('pending.json'), false)
  assert.match(f.files.get('token.enc.json'), /^fixture-encrypted:/)
  assert.deepEqual(f.secrets, ['encrypt', 'decrypt'])
  assert.deepEqual(f.requests.map(request => request.path), ['/token', '/calendar/v3/users/me/calendarList', '/calendar/v3/calendars'])
  assert.ok([...f.files.values()].every(data => !data.includes('fixture-refresh')))

  assert.equal(f.provider.disconnect().connected, false)
  assert.equal(f.provider.source(), null)
  assert.equal(f.files.has('token.enc.json'), false)
  assert.equal(JSON.parse(f.files.get('state.json')).calendarId, 'managed@group.test')
})

test('reuses legacy connection artifacts and keeps confirmed selected calendars on a transient list failure', async t => {
  let listStatus = 200
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path === `/calendar/v3/${CALENDAR_LIST}`) {
      if (listStatus === 503) return json({ error: { message: 'sensitive provider text', status: 'BACKEND_ERROR' } }, 503)
      if (listStatus === 403) return json({ error: { errors: [{ reason: 'insufficientPermissions' }] } }, 403)
      if (request.url.searchParams.get('pageToken') === 'second') return json({ items: [{ id: 'p', summary: 'Primary', primary: true }] })
      return json({ nextPageToken: 'second', items: [
        { id: 'managed@group.test', summary: 'Owned by Atelier' }, { id: 'hidden', hidden: true },
        { id: 'shared', summary: 'Shared', backgroundColor: '#00FFAA', accessRole: 'freeBusyReader' }
      ] })
    }
    return unexpected(request)
  }, { connected: true })
  assert.equal(f.provider.status().connected, true)
  assert.deepEqual(f.secrets, [])
  const list = await f.provider.listSources()
  assert.deepEqual(list.calendars.map(item => [item.id, item.selected]), [['p', true], ['shared', false]])
  await assert.rejects(f.provider.selectCalendars({ calendarIds: ['hidden'] }), /不在你目前/)
  const choice = await f.provider.selectCalendars({ calendarIds: ['shared', 'shared'] })
  assert.deepEqual(choice.calendars.map(item => [item.id, item.selected]), [['p', false], ['shared', true]])
  assert.equal(choice.calendars[1].color, '#00ffaa')
  assert.deepEqual(JSON.parse(f.files.get('state.json')).selectedCalendarIds, ['shared'])
  assert.deepEqual(f.secrets, ['decrypt'])

  listStatus = 503
  const stale = await f.provider.listSources()
  assert.deepEqual(stale.calendars, choice.calendars)
  assert.match(stale.error, /503 BACKEND_ERROR/)
  assert.doesNotMatch(stale.error, /sensitive provider text/)
  listStatus = 403
  assert.deepEqual(await f.provider.listSources(), { state: 'needs_reauth', error: '要重新授權一次，才能列出你的日曆。', calendars: [] })
})

test('clips and deduplicates meetings while preserving stable primary IDs and calendar privacy', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path.endsWith('/calendars/primary-id/events')) {
      assert.equal(Date.parse(request.url.searchParams.get('timeMin')), instantAt(date, 0))
      assert.equal(Date.parse(request.url.searchParams.get('timeMax')), instantAt(date, 1440))
      assert.equal(request.url.searchParams.get('singleEvents'), 'true')
      if (request.url.searchParams.get('pageToken') === 'page-2') {
        return json({ items: [event('page-two', 480, 510, { summary: 'Second page', iCalUID: 'recurring' })] })
      }
      return json({ nextPageToken: 'page-2', items: [
        event('overnight-in', -30, 15, { summary: '  Arrivals  ' }),
        event('primary-copy', 30, 60, { iCalUID: 'same' }),
        event('own-block', 80, 90, { extendedProperties: { private: { atelierBlockId: 'block' } } }),
        event('transparent', 80, 90, { transparency: 'transparent' }),
        event('declined', 80, 90, { attendees: [{ self: true, responseStatus: 'declined' }] }),
        event('canceled', 90, 100, { status: 'cancelled' }),
        { id: 'all-day', start: { date }, end: { date: time.addDays(date, 1) } }
      ] })
    }
    if (request.path.endsWith('/calendars/work/events')) return json({ accessRole: 'freeBusyReader', items: [
      event('work-copy', 30, 60, { iCalUID: 'same', summary: 'Shared meeting' }),
      event('moved', 510, 540, { summary: 'Moved instance', iCalUID: 'recurring' }),
      event('overnight', 1425, 1500), event('focus', 1200, 1250, { eventType: 'focusTime' })
    ] })
    return unexpected(request)
  }, { connected: true, state: { selectedCalendarIds: ['work', 'primary-id'], primaryCalendarId: 'primary-id' } })
  const results = await f.provider.source().busyEvents(date)
  const tag = createHash('sha256').update('work').digest('base64url').slice(0, 10)
  assert.deepEqual(results, [
    { id: 'overnight-in', title: 'Arrivals', start: 0, end: 15 },
    { id: 'primary-copy', title: 'Shared meeting', start: 30, end: 60 },
    { id: 'page-two', title: 'Second page', start: 480, end: 510 },
    { id: `moved~${tag}`, title: 'Moved instance', start: 510, end: 540 },
    { id: `overnight~${tag}`, title: '忙碌', start: 1425, end: 1440 }
  ])
  assert.equal(f.requests.filter(request => request.path === '/token').length, 1)
})

test('writes blocks to the managed calendar, distinguishes a missing update and treats an already deleted event as removed', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    assert.equal(request.headers.Authorization, 'Bearer fixture-access')
    const calendar = '/calendar/v3/calendars/managed%40group.test/events'
    if (request.method === 'POST' && request.path === calendar) {
      const block = JSON.parse(request.body)
      assert.equal(Date.parse(block.start.dateTime), instantAt(date, 540))
      assert.equal(Date.parse(block.end.dateTime), instantAt(date, 600))
      assert.deepEqual(block.extendedProperties.private, { atelierBlockId: 'block-1', atelierKind: 'focus' })
      return json({ id: 'remote#block' })
    }
    if (request.method === 'PATCH' && request.path === `${calendar}/remote%23block`) return json({})
    if (request.method === 'PATCH' && request.path === `${calendar}/gone`) return json({}, 404)
    if (request.method === 'DELETE' && request.path === `${calendar}/retry`) return json({ error: { status: 'BACKEND_ERROR' } }, 500)
    if (request.method === 'DELETE' && request.path === `${calendar}/gone`) return json({}, 410)
    return unexpected(request)
  }, { connected: true })
  const source = f.provider.source()
  assert.equal(source.kind, 'google')
  const block = { blockId: 'block-1', date, kind: 'focus', title: 'Fixture', start: 540, end: 600, description: null }
  assert.equal(await source.createBlock(block), 'remote#block')
  assert.equal(await source.updateBlock('remote#block', block), 'updated')
  assert.equal(await source.updateBlock('gone', block), 'not_found')
  await assert.rejects(source.removeBlock('retry'), /500 BACKEND_ERROR/)
  assert.match(f.provider.status().lastError, /500 BACKEND_ERROR/)
  assert.equal(await source.removeBlock('gone'), undefined)
  assert.equal(f.provider.status().lastError, null)
})

test('refreshes once on a rejected access token and converts a revoked grant to a reconnect status', async t => {
  let tokenCalls = 0
  let revoke = false
  const f = fixture(t, request => {
    if (request.path === '/token') {
      tokenCalls++
      return revoke ? json({ error: 'invalid_grant', error_description: 'sensitive upstream text' }, 400) : refresh(`access-${tokenCalls}`)
    }
    if (request.path === `/calendar/v3/${CALENDAR_LIST}`) {
      if (revoke || request.headers.Authorization === 'Bearer access-1') return json({}, 401)
      assert.equal(request.headers.Authorization, 'Bearer access-2')
      return json({ items: [] })
    }
    return unexpected(request)
  }, { connected: true })
  assert.equal((await f.provider.listSources()).state, 'connected')
  assert.equal(tokenCalls, 2)
  revoke = true
  const result = await f.provider.listSources()
  assert.equal(result.state, 'needs_reauth')
  assert.equal(tokenCalls, 3)
  assert.match(result.error, /重新授權/)
  assert.doesNotMatch(result.error, /sensitive upstream text/)
})

test('disposal cannot commit a grant whose token exchange was in flight', async t => {
  let resolveExchange
  const f = fixture(t, request => {
    if (request.path === '/token') return new Promise(resolve => { resolveExchange = resolve })
    return unexpected(request)
  })
  f.provider.startAuth()
  const finishing = f.provider.connect({ code: 'fixture-code' })
  assert.equal(typeof resolveExchange, 'function')
  f.dispose()
  resolveExchange(json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', scope: scopes.join(' ') }))
  await assert.rejects(finishing, /擴充已停止/)
  assert.equal(f.files.has('token.enc.json'), false)
  assert.equal(f.provider.source(), null)
  assert.deepEqual(f.secrets, [])
})

test('disconnecting while calendars load cannot overwrite confirmed selections', async t => {
  let finishList, beginList
  const listing = new Promise(resolve => { beginList = resolve })
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path === `/calendar/v3/${CALENDAR_LIST}`) {
      beginList()
      return new Promise(resolve => { finishList = resolve })
    }
    return unexpected(request)
  }, { connected: true, state: { selectedCalendarIds: ['original'] } })
  const choosing = f.provider.selectCalendars({ calendarIds: ['replacement'] })
  await listing
  f.provider.disconnect()
  finishList(json({ items: [{ id: 'replacement' }] }))
  await assert.rejects(choosing, /授權已變更/)
  assert.deepEqual(JSON.parse(f.files.get('state.json')).selectedCalendarIds, ['original'])
})

test('rejects stale or denied OAuth requests and incomplete grants before Calendar or vault changes', async t => {
  let exchange = token({ refresh_token: undefined })
  let exchangeStatus = 200
  const f = fixture(t, request => request.path === '/token' ? json(exchange, exchangeStatus) : unexpected(request))
  await assert.rejects(f.provider.connect({ code: 'fixture-code' }), /找不到進行中的 Google 授權/)
  f.provider.startAuth()
  await assert.rejects(f.provider.connect({ code: 'http://127.0.0.1:8765/?error=access_denied' }), /拒絕/)
  const pending = JSON.parse(f.files.get('pending.json'))
  f.files.set('pending.json', JSON.stringify({ ...pending, expiresAt: 0 }))
  await assert.rejects(f.provider.connect({ code: 'fixture-code' }), /15 分鐘/)
  assert.equal(f.files.has('pending.json'), false)
  assert.equal(f.requests.length, 0)

  f.provider.startAuth()
  await assert.rejects(f.provider.connect({ code: 'fixture-code' }), /myaccount\.google\.com\/permissions/)
  exchange = token({ scope: scopes.slice(0, 2).join(' ') })
  await assert.rejects(f.provider.connect({ code: 'fixture-code' }), /勾選所有權限/)
  exchangeStatus = 400
  exchange = { error: 'invalid_grant', error_description: `private fixture-code for ${clientFixture.installed.client_secret}` }
  await assert.rejects(f.provider.connect({ code: 'fixture-code' }), error => {
    assert.match(error.message, /400 invalid_grant/)
    assert.doesNotMatch(error.message, /private|fixture-code|fixture-client-secret/)
    return true
  })
  assert.deepEqual(f.requests.map(request => request.path), ['/token', '/token', '/token'])
  assert.equal(f.provider.status().connected, false)
  assert.deepEqual(f.secrets, [])
})

test('keeps no grant when encrypted storage fails, then reuses the managed calendar and prior selection', async t => {
  const selection = { selectedCalendarIds: ['work'], primaryCalendarId: 'primary-id' }
  const files = new Map([['state.json', JSON.stringify(selection)]])
  const f = fixture(t, request => {
    if (request.path.endsWith('/calendarList')) return json({ items: [{ primary: true, id: 'mei@example.com' }] })
    if (request.path === '/token') return json(token())
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') return json({ id: 'managed@group.test' })
    if (request.method === 'GET' && request.path === '/calendar/v3/calendars/managed%40group.test') return json({ id: 'managed@group.test' })
    return unexpected(request)
  }, { files })
  const original = f.vault.encrypt
  f.vault.encrypt = async () => { throw new Error('SOPS stderr with fixture-refresh') }
  f.provider.startAuth()
  await assert.rejects(f.provider.connect({ code: 'first-authorization-code' }), error => {
    assert.match(error.message, /SOPS age 金鑰/)
    assert.doesNotMatch(error.message, /fixture-refresh|stderr/)
    return true
  })
  assert.equal(f.files.has('token.enc.json'), false)
  assert.deepEqual(JSON.parse(f.files.get('state.json')), { calendarId: 'managed@group.test', connectedAt: null, ...selection })

  f.vault.encrypt = original
  f.provider.startAuth()
  assert.equal((await f.provider.connect({ code: 'second-authorization-code' })).calendarId, 'managed@group.test')
  assert.deepEqual(f.requests.filter(request => request.path !== '/token' && !request.path.endsWith('/calendarList')).map(request => [request.method, request.path]), [
    ['POST', '/calendar/v3/calendars'], ['GET', '/calendar/v3/calendars/managed%40group.test']
  ])
  assert.deepEqual(f.secrets, ['encrypt', 'decrypt'])
  assert.equal(f.provider.disconnect().connected, false)
  assert.deepEqual(JSON.parse(f.files.get('state.json')), { calendarId: 'managed@group.test', connectedAt: null, ...selection })
})

test('an older grant can still supply primary meetings while calendar selection requires fresh permission', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path.endsWith('/calendars/primary/events')) return json({ items: [event('standup', 540, 570, { summary: 'Standup' })] })
    return unexpected(request)
  }, { connected: true, tokenScopes: scopes.slice(0, 2) })
  assert.deepEqual(await f.provider.listSources(), { state: 'needs_reauth', error: '要重新授權一次，才能列出你的日曆。', calendars: [] })
  await assert.rejects(f.provider.selectCalendars({ calendarIds: ['primary'] }), /重新授權/)
  assert.equal(f.requests.length, 0)
  assert.deepEqual(await f.provider.source().busyEvents(date), [{ id: 'standup', title: 'Standup', start: 540, end: 570 }])
  assert.deepEqual(f.requests.map(request => request.path), ['/token', '/calendar/v3/calendars/primary/events'])
  assert.equal(Object.hasOwn(JSON.parse(f.files.get('state.json')), 'selectedCalendarIds'), false)
})

test('coalesces the early refresh, bounds a hard 401 to one retry and sanitizes errors', async t => {
  let clock = instantAt(date, 0), refreshes = 0, mode = 'ok'
  t.mock.method(Date, 'now', () => clock)
  const f = fixture(t, request => {
    if (request.path === '/token') {
      const form = new URLSearchParams(request.body)
      assert.equal(form.get('grant_type'), 'refresh_token')
      assert.equal(form.get('refresh_token'), 'fixture-refresh')
      return refresh(`fixture-access-${++refreshes}`)
    }
    if (request.path.endsWith('/calendars/primary/events')) {
      if (mode === 'reject') return json({ error: { errors: [{ reason: 'authError', message: 'private fixture-access' }] } }, 401)
      if (mode === 'network') throw new Error('request ECONNREFUSED Bearer fixture-access')
      assert.equal(request.headers.Authorization, `Bearer fixture-access-${refreshes}`)
      return json({ items: [] })
    }
    return unexpected(request)
  }, { connected: true })
  const source = f.provider.source()
  await source.busyEvents(date)
  clock += 3600_000 - 61_000
  await f.provider.source().busyEvents(date)
  assert.equal(refreshes, 1)
  clock += 2000
  await Promise.all([source.busyEvents(date), f.provider.source().busyEvents(date)])
  assert.equal(refreshes, 2)

  mode = 'reject'
  const beforeFailure = f.requests.length
  await assert.rejects(source.busyEvents(date), /401 authError/)
  assert.equal(f.requests.length - beforeFailure, 3)
  assert.equal(refreshes, 3)
  assert.doesNotMatch(f.provider.status().lastError, /private|fixture-access/)
  mode = 'network'
  await assert.rejects(source.busyEvents(date), error => {
    assert.match(error.message, /連線失敗或逾時/)
    assert.doesNotMatch(error.message, /ECONNREFUSED|fixture-access/)
    return true
  })
  for (const [key, data] of f.files) if (key !== 'client.json') assert.doesNotMatch(data, /fixture-access/)
  mode = 'ok'
  await source.busyEvents(date)
  assert.equal(f.provider.status().lastError, null)
})

test('partially failing calendars preserve good results, clear errors on deselection and fail together on a revoked grant', async t => {
  let mode = 'partial'
  const items = [{ id: 'primary-id', primary: true }, { id: 'unavailable', summary: 'Work' }]
  const f = fixture(t, request => {
    if (request.path === '/token') return mode === 'revoked' ? json({ error: 'invalid_grant' }, 400) : refresh()
    if (request.path.endsWith(`/${CALENDAR_LIST}`)) return json({ items })
    if (request.path.endsWith('/calendars/primary-id/events')) {
      if (mode === 'all-fail') return json({ error: { status: 'SERVICE_UNAVAILABLE' } }, 503)
      return json({ items: [event('standup', 540, 570, { summary: 'Standup' })] })
    }
    if (request.path.endsWith('/calendars/unavailable/events')) {
      if (mode === 'revoked') return json({}, 401)
      return json({ error: { errors: [{ reason: 'notFound', message: 'private provider body' }] } }, 404)
    }
    return unexpected(request)
  }, { connected: true })
  const source = f.provider.source()
  await f.provider.selectCalendars({ calendarIds: ['unavailable', 'primary-id'] })
  assert.deepEqual(await source.busyEvents(date), [{ id: 'standup', title: 'Standup', start: 540, end: 570 }])
  assert.equal(f.provider.status().lastError, null)
  const partial = await f.provider.listSources()
  assert.match(partial.error, /「Work」.*404 notFound/)
  assert.doesNotMatch(partial.error, /private provider body/)

  mode = 'all-fail'
  await assert.rejects(source.busyEvents(date), /503 SERVICE_UNAVAILABLE/)
  assert.match(f.provider.status().lastError, /503 SERVICE_UNAVAILABLE/)
  mode = 'partial'
  await f.provider.selectCalendars({ calendarIds: ['primary-id'] })
  await source.busyEvents(date)
  assert.equal((await f.provider.listSources()).error, null)

  await f.provider.selectCalendars({ calendarIds: ['primary-id', 'unavailable'] })
  mode = 'revoked'
  await assert.rejects(source.busyEvents(date), /重新授權/)
  assert.match(f.provider.status().lastError, /重新授權/)

  mode = 'partial'
  await f.provider.selectCalendars({ calendarIds: [] })
  const beforeEmpty = f.requests.length
  assert.deepEqual(await source.busyEvents(date), [])
  assert.equal(f.requests.length, beforeEmpty)
})

// ---- Accounts connected through Atelier's OAuth broker (API 1.34).

const bearer = request => String(request.headers.Authorization).slice(7)
const block = { blockId: 'block-1', date, kind: 'focus', title: 'Fixture', start: 540, end: 600, description: null }

test('connect-account: one press connects Timebox to the account with broker tokens and no stored grant', async t => {
  const f = fixture(t, request => {
    assert.match(bearer(request), /^broker-mei/)
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') return json({ id: 'atelier@group.test' })
    if (request.path === `/calendar/v3/${CALENDAR_LIST}`) return json({ items: [{ id: 'mei@example.com', summary: 'Mei', primary: true }] })
    if (request.path === '/calendar/v3/calendars/primary/events') return json({ items: [event('meet', 600, 660, { summary: 'Review' })] })
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars/atelier%40group.test/events') return json({ id: 'remote-block' })
    return unexpected(request)
  }, { configured: false })
  assert.deepEqual(await f.commands.status(), { state: 'disconnected', kind: null, account: null, error: null, calendarName: 'Atelier 時間盒' })
  assert.equal(f.provider.source(), null)
  const status = await f.connectAccount('Mei@example.com')
  assert.deepEqual([status.state, status.kind, status.account, status.error], ['connected', 'account', 'mei@example.com', null])
  assert.deepEqual(f.provider.status(), { clientConfigured: true, connected: true, calendarName: 'Atelier 時間盒', calendarId: 'atelier@group.test', lastError: null })
  assert.deepEqual(JSON.parse(f.files.get('account.json')), { version: 1, credential: 'grant-mei', account: 'mei@example.com', calendarId: 'atelier@group.test',
    connectedAt: JSON.parse(f.files.get('account.json')).connectedAt })
  assert.equal(JSON.parse(f.files.get('state.json')).calendarId, 'atelier@group.test')
  assert.equal(f.files.has('token.enc.json'), false)
  const sources = await f.provider.listSources()
  assert.deepEqual([sources.state, sources.calendars.map(c => c.id)], ['connected', ['mei@example.com']])
  assert.deepEqual(await f.provider.source().busyEvents(date), [{ id: 'meet', title: 'Review', start: 600, end: 660 }])
  assert.equal(await f.provider.source().createBlock(block), 'remote-block')
  assert.equal(f.requests.some(request => request.url.hostname === 'oauth2.googleapis.com'), false)
  assert.deepEqual(f.secrets, [])
  assert.deepEqual(f.released, [])
})

test('connect-account: a refused token is replaced once with a fresh one; a refused grant asks to reconnect in settings', async t => {
  const f = fixture(t, request => {
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') return json({ id: 'atelier@group.test' })
    if (request.method === 'GET' && request.path === '/calendar/v3/calendars/atelier%40group.test') return json({ id: 'atelier@group.test' })
    if (request.path === '/calendar/v3/calendars/primary/events') return bearer(request).endsWith('-fresh') ? json({ items: [] }) : json({}, 401)
    if (request.path === `/calendar/v3/${CALENDAR_LIST}`) return json({ items: [] })
    return unexpected(request)
  }, { configured: false })
  await f.connectAccount('mei@example.com')
  assert.deepEqual(await f.provider.source().busyEvents(date), [])
  assert.deepEqual(f.broker.calls.map(([, fresh]) => fresh), [true, false, true])
  f.broker.grants.get('grant-mei').status = 'reauth'
  const lapsed = await f.provider.listSources()
  assert.equal(lapsed.state, 'needs_reauth')
  assert.match(lapsed.error, /設定 → Google 日曆 重新連接/)
  assert.equal((await f.commands.status()).state, 'reauth')
  // 重新連接 with the same account gives the same grant back and clears it.
  await f.connectAccount('mei@example.com')
  assert.equal((await f.commands.status()).state, 'connected')
  assert.equal((await f.provider.listSources()).state, 'connected')
  // A token refusal while reading shows on the settings page until a token works again.
  f.broker.fail = 'oauth_reauth'
  await assert.rejects(f.provider.source().busyEvents(date), /重新連接/)
  assert.equal((await f.commands.status()).state, 'reauth')
  f.broker.fail = null
  assert.deepEqual(await f.provider.source().busyEvents(date), [])
  assert.equal((await f.commands.status()).state, 'connected')
  assert.deepEqual(f.released, [])
})

test('connect-account: refused grants go back to Atelier, reconnect is pinned and disconnect is per account', async t => {
  const f = fixture(t, request => {
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') return json({ id: 'atelier@group.test' })
    if (request.method === 'GET' && request.path === '/calendar/v3/calendars/atelier%40group.test') return json({ id: 'atelier@group.test' })
    return unexpected(request)
  }, { configured: false })
  await assert.rejects(f.connectAccount('kai@example.org', { grantScopes: scopes.slice(0, 2) }), /缺少日曆權限/)
  assert.deepEqual(f.released, ['grant-kai'])
  assert.equal(f.files.has('account.json'), false)
  const mei = await f.connectAccount('mei@example.com')
  const kai = await f.connectAccount('kai@example.org')
  await assert.rejects(f.commands.link({ credential: 'grant-kai', id: mei.id }), /連線已變更/)
  await assert.rejects(f.commands.disconnect(), /選擇要移除/)
  assert.deepEqual(f.released, ['grant-kai'])
  await f.commands.disconnect({ id: kai.id })
  assert.deepEqual(f.released, ['grant-kai', 'grant-kai'])
  f.broker.view = false
  await assert.rejects(f.commands.status(), /設定 → Google 日曆/)
  f.broker.view = true
  const removed = await f.commands.disconnect()
  assert.equal(removed.state, 'disconnected')
  assert.deepEqual(f.released, ['grant-kai', 'grant-kai', 'grant-mei'])
  assert.equal(f.files.has('account.json'), false)
  assert.equal(f.provider.source(), null)
  // A later connection finds Atelier's calendar again through state.json.
  await f.connectAccount('kai@example.org')
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 2)
})

test('migration: a grant from the paste flow keeps working, and connecting an account supersedes it', async t => {
  const f = fixture(t, request => {
    if (request.path.endsWith('/calendarList')) return json({ items: [{ primary: true, id: 'mei@example.com' }] })
    if (request.path === '/token') return refresh()
    if (request.path === '/calendar/v3/calendars/primary/events') return json({ items: [] })
    // Google lets an app reach only the calendars it created, so the old calendar may be out of reach.
    if (request.method === 'GET' && request.path === '/calendar/v3/calendars/managed%40group.test') return json({ error: { errors: [{ reason: 'notFound' }] } }, 404)
    if (request.method === 'POST' && request.path === '/calendar/v3/calendars') return json({ id: 'atelier@group.test' })
    return unexpected(request)
  }, { connected: true, state: { selectedCalendarIds: ['primary'], primaryCalendarId: 'primary' } })
  assert.deepEqual(await f.provider.source().busyEvents(date), [])
  assert.deepEqual(await f.commands.status(), { state: 'connected', kind: 'client', account: null, error: null, calendarName: 'Atelier 時間盒' })
  assert.deepEqual(f.broker.calls, [])
  await f.connectAccount('mei@example.com')
  assert.equal(f.files.has('token.enc.json'), false)
  assert.equal(f.files.has('client.json'), true)
  assert.deepEqual(JSON.parse(f.files.get('state.json')).selectedCalendarIds, ['primary'])
  assert.equal(f.provider.status().calendarId, 'atelier@group.test')
  const before = f.requests.filter(request => request.path === '/token').length
  assert.deepEqual(await f.provider.source().busyEvents(date), [])
  assert.equal(f.requests.filter(request => request.path === '/token').length, before)
  assert.equal(bearer(f.requests.at(-1)), 'broker-mei')
})

test('the settings view connects with one press and reconnects pinned to the account', async t => {
  const { JSDOM } = require('jsdom')
  const fs = require('node:fs')
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  let status = { state: 'disconnected', kind: null, account: null, error: null, calendarName: 'Atelier 時間盒' }
  const calls = [], plain = value => JSON.parse(JSON.stringify(value))
  let hostState
  const subscribers = new Set()
  // The view's i18n and the app both listen; a late listener gets the current state, as the host does.
  const activateView = (next) => {
    hostState = next
    for (const receive of subscribers) receive(next)
  }
  w.setInterval = () => 1
  w.atelierView = {
    onState(fn) {
      subscribers.add(fn)
      if (hostState) fn(hostState)
      return () => subscribers.delete(fn)
    },
    requestHost: async (name, value) => (calls.push([name, plain(value)]), { id: 'grant-mei', provider: 'google', account: 'mei@example.com' }),
    call: async (name, args) => {
      const op = name.split('.')[1]
      calls.push([op, plain(args)])
      if (op === 'link') status = { ...status, state: 'reauth', kind: 'account', account: 'mei@example.com', error: 'Google 日曆授權已失效。' }
      if (op === 'link') return { id: 'default' }
      return plain({ connections: status.account ? [{ ...status, id: 'default', selectedCount: 1 }] : [] })
    }
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))
  const button = text => [...w.document.querySelectorAll('button')].find(b => b.textContent === text)
  activateView({ active: true })
  for (let i = 0; i < 100 && !button('連接 Google 帳號'); i++) await settle()
  assert.equal(button('連接 Google 帳號').dataset.variant, 'primary')
  assert.equal(button('移除連線'), undefined)
  activateView({ active: true, locale: 'en' })
  for (let i = 0; i < 100 && !button('Connect Google account'); i++) await settle()
  assert.ok(w.document.querySelector('h1').textContent === 'Google Calendar')
  activateView({ active: true, locale: 'zh-TW' })
  for (let i = 0; i < 100 && !button('連接 Google 帳號'); i++) await settle()
  button('連接 Google 帳號').click()
  for (let i = 0; i < 100 && !button('重新連接'); i++) await settle()
  assert.match(w.document.body.textContent, /mei@example\.com需要重新連接/)
  assert.equal(w.document.querySelector('[role=alert]').textContent, 'Google 日曆授權已失效。')
  assert.equal(button('重新連接').dataset.variant, 'primary')
  assert.ok(button('移除連線'))
  button('重新連接').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => !['status', 'requests'].includes(op)), [
    ['connect-account', { provider: 'google', title: '連接 Google 帳號' }],
    ['link', { credential: 'grant-mei', add: true }],
    ['connect-account', { provider: 'google', title: '連接 Google 帳號', account: 'mei@example.com' }],
    ['link', { credential: 'grant-mei', id: 'default' }]
  ])
})

test('Calendar keeps an event draft during refresh and validates times across languages', async t => {
  const { JSDOM } = require('jsdom')
  const fs = require('node:fs')
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  const listeners = new Set()
  let locale = 'en', offline = false
  const activate = active => { for (const fn of listeners) fn({ locale, active }) }
  const writes = []
  w.setInterval = () => 1
  w.atelierView = {
    onState(fn) { listeners.add(fn); fn({ active: true, locale }); return () => listeners.delete(fn) },
    async call(name, args) {
      if (name.endsWith('.requests')) return []
      if (name.endsWith('.create')) {
        writes.push(args)
        return { url: 'https://calendar.google.com/event?eid=demo' }
      }
      if (offline) throw new Error('fixture offline')
      if (name.endsWith('.sources')) return { state: 'connected', calendars: [
        { id: 'work', selected: true, name: 'Studio', writable: true },
        { id: 'read', selected: false, name: 'Team', writable: false }
      ] }
      return { connections: [{ id: 'default', write: true, selectedCount: 1, state: 'connected', canCreate: true, kind: 'account', account: 'mei@example.com', calendarName: 'Studio' }] }
    }
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))
  for (let i = 0; i < 100 && !w.document.querySelector('[data-part=connection-row]'); i++) await settle()
  w.document.querySelector('[data-part=connection-row]').click()
  for (let i = 0; i < 100 && !w.document.querySelector('form'); i++) await settle()
  for (let i = 0; i < 100 && !w.document.querySelector('option[value=work]'); i++) await settle()
  const destination = w.document.querySelector('select')
  assert.deepEqual([...destination.options].map(o => o.value).filter(Boolean), ['primary', 'work'])
  destination.value = 'work'
  destination.dispatchEvent(new w.Event('change', { bubbles: true }))
  w.document.querySelector('input[value="read"]').click()
  const [title, start, end] = w.document.querySelectorAll('form input')
  const set = (input, value) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  const button = w.document.querySelector('form button')
  assert.ok(w.document.querySelector('[data-part=connection-back]'))
  set(title, 'Demo')
  set(start, '2030-04-21T11:00')
  set(end, '2030-04-21T10:00')
  await settle()
  assert.equal(button.disabled, true)
  assert.equal(end.getAttribute('aria-invalid'), 'true')
  assert.match(w.document.getElementById(end.getAttribute('aria-describedby')).textContent, /after/)
  set(end, '2030-04-21T12:00')
  locale = 'zh-TW'
  const refresh = async () => { activate(false); activate(true); await settle() }
  offline = true
  await refresh()
  assert.equal(w.document.querySelector('[role=alert]'), null)
  await refresh()
  assert.match(w.document.querySelector('[role=alert]').textContent, /無法讀取/)
  offline = false
  await refresh()
  assert.equal(w.document.querySelector('[role=alert]'), null)
  assert.equal(w.document.querySelector('form input'), title)
  assert.equal(title.value, 'Demo')
  assert.equal(button.disabled, false)
  assert.equal(writes.length, 0)
  button.click()
  await settle()
  assert.equal(writes.length, 1)
  assert.equal(writes[0].title, 'Demo')
  assert.equal(writes[0].calendarId, 'work')
  assert.equal(w.document.querySelector('input[value="read"]').checked, true)
  assert.equal(writes[0].account, 'mei@example.com')
  assert.equal(w.document.querySelector('form a').href, 'https://calendar.google.com/event?eid=demo')
})

test('Calendar operations require the full grant and run against a fixed API after approval', async t => {
  const f = fixture(t, request => {
    if (request.path === '/calendar/v3/calendars') return json({ id: 'atelier@group.test' })
    if (request.path === '/calendar/v3/calendars/primary/events')
      return json({ id: 'abc', htmlLink: 'https://calendar.google.com/event?eid=abc' })
    if (request.path === '/calendar/v3/calendars/primary/acl/user%3Amei%40example.org') return new Response(null, { status: 204 })
    return unexpected(request)
  })
  t.after(() => f.dispose())
  const account = 'mei@example.org'
  const status = await f.connectAccount(account)
  assert.equal(status.canCreate, true)
  assert.equal((await f.commands.operations()).operations.length, 38)
  const event = { account, title: 'Focus', start: 1900000000000, end: 1900003600000 }
  await assert.rejects(f.commands.create({ ...event, account: 'different@example.org' }))
  await assert.rejects(f.commands.create({ ...event, end: event.start }))
  assert.equal((await f.commands.create({ ...event, attendees: [{ email: 'guest@example.org' }] })).url, 'https://calendar.google.com/event?eid=abc')
  assert.deepEqual(JSON.parse(f.requests[1].body), { summary: event.title, start: { dateTime: new Date(event.start).toISOString() }, end: { dateTime: new Date(event.end).toISOString() } })
  f.broker.view = false
  const request = { key: 'revoke', account, operation: 'acl.delete', path: { calendarId: 'primary', ruleId: 'user:mei@example.org' } }
  for (const bad of [{ operation: 'other' }, { query: { access_token: 'fake' } }, { body: {} },
    ...['..', '%2f', 'https://example.invalid', '../confusion'].map(calendarId => ({ path: { ...request.path, calendarId } }))])
    await assert.rejects(f.commands.request({ ...request, ...bad }))
  const draft = await f.commands.request(request)
  assert.equal(draft.state, 'pending')
  assert.equal(f.requests.length, 2)
  await assert.rejects(f.commands.review({ id: draft.id, approve: true }))
  f.broker.view = true
  assert.equal((await f.commands.review({ id: draft.id, approve: true })).state, 'completed')
  assert.equal(f.requests.length, 3)
  assert.equal(f.requests.at(-1).method, 'DELETE')
  assert.equal(f.requests.at(-1).path, '/calendar/v3/calendars/primary/acl/user%3Amei%40example.org')
  f.broker.grants.get('grant-mei').scopes = [...scopes]
  assert.equal((await f.commands.status()).canCreate, false)
  assert.deepEqual((await f.commands.operations()).accounts, [])
  assert.deepEqual(await f.provider.source().busyEvents(date), [])
  await assert.rejects(f.commands.create(event))
})

test('independent accounts share a picker and a deduplicated busy feed, with writes pinned across switches and restarts', async t => {
  const receive = request => {
    const account = bearer(request).includes('mei') ? 'mei' : 'kai'
    if (request.path === '/calendar/v3/calendars') return json({ id: 'managed-' + account })
    if (request.path.endsWith('/calendarList')) return json({ items: [
      { id: 'personal', summary: 'Primary', primary: true, accessRole: 'owner' },
      { id: 'team', summary: 'Team', accessRole: 'writer' },
      { id: 'readonly', summary: 'Other', accessRole: 'reader' }
    ] })
    if (request.method === 'GET' && request.path.endsWith('/events')) return json({ items: [
      event('same', 600, 660, { summary: 'Shared', iCalUID: 'meeting' }),
      event('unique-' + account, 720, 730, { summary: account })
    ] })
    if (request.path === '/calendar/v3/calendars/team/events') return json({ htmlLink: 'https://calendar.google.com/event' })
    assert.ok(request.path.startsWith('/calendar/v3/calendars/managed-' + account + '/events'))
    return json({ id: 'eventremote' })
  }
  const first = fixture(t, receive, { configured: false })
  const mei = await first.connectAccount('mei@example.com')
  const kai = await first.connectAccount('kai@example.org')
  const { connections } = await first.commands.status({ all: true })
  assert.deepEqual(connections.map(c => [c.id, c.write]), [[mei.id, true], [kai.id, false]])
  assert.equal((await first.commands.operations()).accounts.length, 2)
  await first.commands.select({ id: kai.id, calendarIds: ['personal', 'team'] })
  assert.deepEqual((await first.commands.sources({ id: mei.id })).calendars.map(c => c.selected), [true, false, false])
  const list = await first.provider.listSources()
  assert.equal(new Set(list.calendars.map(c => c.id)).size, 6)
  assert.equal(list.calendars.filter(c => c.selected).length, 3)
  const chosen = list.calendars.filter(c => c.name.endsWith('Team')).map(c => c.id)
  await first.provider.selectCalendars({ calendarIds: chosen })
  assert.deepEqual((await first.commands.sources({ id: kai.id })).calendars.map(c => c.selected), [false, true, false])
  await assert.rejects(first.provider.selectCalendars({ calendarIds: ['team'] }), /連線已變更/)
  const meetings = await first.provider.source().busyEvents(date)
  assert.deepEqual(meetings.map(m => m.title), ['Shared', 'mei', 'kai'])
  const eventInput = { account: kai.account, title: 'User-created', start: 1900000000000, end: 1900003600000 }
  await assert.rejects(first.commands.create({ ...eventInput, calendarId: 'readonly' }), /可寫入/)
  assert.equal((await first.commands.create({ ...eventInput, calendarId: 'team' })).url, 'https://calendar.google.com/event')
  assert.equal(bearer(first.requests.at(-1)), 'broker-kai')
  const original = await first.provider.source().createBlock(block)
  await first.commands.destination({ id: kai.id })
  const second = await first.provider.source().createBlock(block)
  assert.equal(original, 'eventremote')
  assert.notEqual(original, second)
  first.dispose()

  const next = fixture(t, receive, { files: first.files, configured: false })
  next.broker.grants = first.broker.grants
  assert.equal(next.provider.status().calendarId, 'managed-kai')
  assert.deepEqual((await next.provider.listSources()).calendars.filter(c => c.selected).map(c => c.id), chosen)
  await next.provider.source().updateBlock(original, block)
  assert.equal(bearer(next.requests.at(-1)), 'broker-mei')
  await next.provider.source().removeBlock(second)
  assert.equal(bearer(next.requests.at(-1)), 'broker-kai')
  await next.commands.disconnect({ id: kai.id })
  await assert.rejects(next.provider.source().updateBlock(second, block), /連線已變更/)
  await assert.rejects(next.provider.source().createBlock(block), /寫入帳號/)
  await next.commands.destination({ id: mei.id })
  assert.equal((await next.provider.source().createBlock(block)), original)
  assert.equal(bearer(next.requests.at(-1)), 'broker-mei')
  assert.deepEqual(next.released, ['grant-kai'])
  assert.equal((await next.commands.operations()).accounts.length, 1)
})

test('adding a broker account keeps a migrated client and survives a refused secondary grant', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path === '/calendar/v3/calendars') return json({ id: 'managed-second' })
    if (request.path.endsWith('/events')) return json({ items: [event('still-available', 660, 680)] })
    return unexpected(request)
  }, { connected: true })
  f.broker.grants.set('grant-kai', {
    account: 'kai@example.org', status: 'ok', scopes: [...scopes, require('./operations.cjs').scope], token: 'broker-kai'
  })
  const kai = await f.commands.link({ credential: 'grant-kai', add: true })
  assert.equal(f.files.has('token.enc.json'), true)
  assert.deepEqual((await f.commands.status({ all: true })).connections.map(c => c.kind), ['client', 'account'])
  f.broker.grants.get('grant-kai').status = 'reauth'
  assert.equal((await f.provider.source().busyEvents(date)).length, 1)
  await assert.rejects(f.commands.destination({ id: kai.id }), /連線已變更/)
  await f.commands.disconnect({ id: kai.id })
  assert.equal(f.provider.status().calendarId, 'managed@group.test')
  assert.deepEqual(f.released, ['grant-kai'])
})

test('disconnected legacy client state and untagged events cannot move to an unrelated new account', async t => {
  const old = fixture(t, unexpected, { connected: true, state: { selectedCalendarIds: ['old-source'] } })
  await old.commands.disconnect({ id: 'default' })
  old.dispose()
  const f = fixture(t, request => {
    if (request.path === '/calendar/v3/calendars') return json({ id: 'managed-new' })
    if (request.path.endsWith('/events')) return json({ id: 'new-event' })
    return unexpected(request)
  }, { files: old.files })
  f.broker.grants.set('grant-kai', { account: 'kai@example.org', status: 'ok',
    scopes: [...scopes, require('./operations.cjs').scope], token: 'broker-kai' })
  const added = await f.commands.link({ credential: 'grant-kai', add: true })
  assert.notEqual(added.id, 'default')
  const source = f.provider.source()
  await assert.rejects(source.createBlock(block), /寫入帳號/)
  await f.commands.destination({ id: added.id })
  await assert.rejects(source.updateBlock('old-event', block), /連線已變更/)
  await assert.rejects(source.removeBlock('old-event'), /連線已變更/)
  assert.deepEqual(f.requests.map(r => r.path), ['/calendar/v3/calendars'])
  assert.deepEqual(JSON.parse(f.files.get('state.json')).selectedCalendarIds, ['old-source'])
  assert.equal(JSON.parse(f.files.get(added.id + '.state.json')).selectedCalendarIds, undefined)
  assert.match(await source.createBlock(block), /^g:[a-f0-9]{32}:new-event$/)
})

test('migration refuses another broker account even when it can access the original shared calendar', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return refresh()
    if (request.path.endsWith('/calendarList')) return json({ items: [{ id: 'mei@example.com', primary: true }] })
    return unexpected(request)
  }, { connected: true })
  f.broker.grants.set('grant-kai', { account: 'kai@example.org', status: 'ok',
    scopes: [...scopes, require('./operations.cjs').scope], token: 'broker-kai' })
  await assert.rejects(f.commands.link({ id: 'default', credential: 'grant-kai' }), /原本的 Google 帳號/)
  assert.equal(f.files.has('token.enc.json'), true)
  assert.equal(f.files.has('account.json'), false)
  assert.deepEqual(f.released, ['grant-kai'])
  assert.equal(f.broker.calls.length, 0)
  assert.equal(f.provider.status().calendarId, 'managed@group.test')
})

test('pasted credentials cannot replace a different client account on reauthorization', async t => {
  const f = fixture(t, request => {
    if (request.path === '/token') return new URLSearchParams(request.body).get('grant_type') === 'refresh_token'
      ? refresh('old-client') : json(token())
    if (request.path.endsWith('/calendarList'))
      return json({ items: [{ id: bearer(request) === 'old-client' ? 'mei@example.com' : 'kai@example.org', primary: true }] })
    return unexpected(request)
  }, { connected: true })
  const before = f.files.get('token.enc.json')
  f.provider.startAuth()
  await assert.rejects(f.provider.connect({ code: 'another-person' }), /原本的 Google 帳號/)
  assert.equal(f.files.get('token.enc.json'), before)
  assert.equal(f.provider.status().calendarId, 'managed@group.test')
  assert.ok(f.requests.every(request => request.path === '/token' || request.path.endsWith('/calendarList')))
})

test('an old Timebox picker cannot clear the calendars of a newly added account', async t => {
  const f = fixture(t, request => {
    if (request.path.endsWith('/calendarList')) return json({ items: [{ id: 'personal', primary: true }] })
    if (request.path === '/calendar/v3/calendars') return json({ id: 'managed' })
    return unexpected(request)
  }, { configured: false })
  await f.connectAccount('mei@example.com')
  await f.connectAccount('kai@example.org')
  const earlier = await f.provider.listSources()
  const third = await f.connectAccount('lin@example.org')
  const selected = async () => (await f.commands.sources({ id: third.id })).calendars[0].selected
  assert.equal(await selected(), true)
  await assert.rejects(f.provider.selectCalendars({ calendarIds: [] }), /連線已變更/)
  const latest = await f.provider.listSources()
  await assert.rejects(f.provider.selectCalendars({ calendarIds: [earlier.calendars[0].id] }), /連線已變更/)
  assert.equal(await selected(), true)
  await f.provider.selectCalendars({ calendarIds: [latest.calendars[0].id] })
  assert.equal(await selected(), false)
})
