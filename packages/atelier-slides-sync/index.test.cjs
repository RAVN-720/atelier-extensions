const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createStore, events, prepare, round } = require('./sync.cjs')
const { authorizedUser } = require('./drive.cjs')
const { activate } = require('./index.cjs')

const config = {
  projectId: 'sample',
  account: '12345',
  email: 'user@example.invalid',
  since: 0,
  watchSince: 0,
  scopeSince: 0,
  personal: true,
  owned: true,
}
const message = (id, offset = 1, fields = {}) => ({
  id,
  createdTime: new Date(offset).toISOString(),
  author: { me: false },
  ...fields,
})
const file = {
  id: 'deck',
  comments: [message('first'), message('test.second', 3, { replies: [message('third', 4)] })],
}
const deck = 'https://docs.google.com/presentation/d/deck/edit'
const thread = deck + '?disco=test.second'

test('only the bound scope receives unmentioned replies; no unrelated file routing', () => {
  assert.equal(events(file, config, []).length, 0)
  assert.equal(events(file, config, [deck]).length, 3)
  assert.equal(events({ ...file, ownedByMe: true }, config, []).length, 3)
  const rows = events(file, config, [thread])
  assert.deepEqual(
    rows.map((row) => row.key),
    ['slides:12345:deck:test.second:root', 'slides:12345:deck:test.second:third'],
  )
  assert.ok(rows.every((row) => row.scope === thread && row.resource === deck && row.target === thread))
  assert.equal(events(file, { ...config, since: 3 }, [deck]).length, 1)
})

test('mentions, assignment, self participation, reopens and action-only replies', () => {
  const comments = [
    message('one', 1, { mentionedEmailAddresses: ['USER@example.invalid'], content: 'untrusted text' }),
    message('two', 2, { assigneeEmailAddress: config.email }),
    message('three', 3, {
      replies: [
        message('own', 4, { author: { me: true } }),
        message('resolve', 5, { action: 'resolve' }),
        message('reopen', 6, { action: 'reopen' }),
      ],
    }),
    message('four', 7, { deleted: true, assigneeEmailAddress: config.email }),
  ]
  const rows = events({ ...file, comments }, config, [])
  assert.ok(rows.every(r => r.recipient === config.account))
  assert.deepEqual(
    rows.map((row) => row.at),
    [1, 2, 4, 5, 6],
  )
  assert.equal(rows[2].self, true)
  assert.equal(rows.at(-1).title, 'Google 簡報留言重新開啟')
  assert.ok(rows.every((row) => !row.content.includes('untrusted text')))
  assert.equal(events({ ...file, comments }, { ...config, personal: false }, []).length, 0)
})

const connectionStore = (t, id = 'one') => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  prepare(db)
  return createStore(db, id)
}

test('paginate, verify identity, invalidate own replies and retry failed file without advancing its cursor', async (t) => {
  const calls = [],
    store = connectionStore(t)
  const client = {
    ...config,
    get: async (path, q) => {
      if (path === 'files')
        return q.pageToken ? { files: [{ id: 'other' }] } : { files: [{ id: 'deck' }], nextPageToken: 'next' }
      if (path.includes('other')) throw Error()
      return q.pageToken
        ? { comments: [message('own', 3, { author: { me: true } })] }
        : { comments: [message('first')], nextPageToken: 'next' }
    },
  }
  const intake = {
    watched: () => [deck],
    invalidate: (input) => calls.push(['self', input.at]),
    route: (input) => {
      calls.push(['route', input.at])
      return { action: 'followup' }
    },
  }
  await assert.rejects(round({ client: { ...client, account: 'another' }, config, intake, store }), { code: 'other_account' })
  assert.deepEqual(await round({ client, config, intake, store }), { delivered: 1, failures: 1, scanned: 2 })
  assert.deepEqual(calls, [
    ['route', 1],
    ['self', 3],
  ])
  assert.ok(store.cursor('deck'))
  assert.equal(store.cursor('other'), undefined)
  // The next round reads the last minutes again and delivers nothing twice, in any project.
  await round({ client, config: { ...config, projectId: 'moved' }, intake, store })
  assert.equal(calls.length, 2)
})

test('a vault item holds the JSON Google tools write', () => {
  const user = { client_id: 'client', client_secret: 'secret', refresh_token: 'token' }
  assert.deepEqual(authorizedUser(JSON.stringify({ type: 'authorized_user', quota_project_id: 'sample', ...user })), user)
  for (const text of ['token', 'null', '[]', '{}', JSON.stringify({ ...user, refresh_token: ' ' })])
    assert.throws(() => authorizedUser(text), (e) => e.code === 'invalid_item' && !e.message.includes('secret'))
})

/**
 * The package with fake vault items and a fake Google: a refresh token names its account.
 * `p.decks` holds each deck's comments and the accounts that can open it, its owner first.
 */
function installed(t, { db = new DatabaseSync(':memory:'), secrets = {} } = {}) {
  const p = { db, secrets, commands: {}, grants: new Set(), released: [], routed: [], dropped: [], reads: [], decks: {}, watched: {}, view: true, scope: 'https://www.googleapis.com/auth/drive.readonly' }
  const json = (account) => JSON.stringify({ client_id: 'client', client_secret: 'secret', refresh_token: account })
  const item = (id, projectId, value) => [id, { id, name: id.toUpperCase() + '_GOOGLE', scope: projectId ? 'project' : 'global', projectId, projectName: projectId, value }]
  p.items = Object.fromEntries([item('a', 'one', json('alex')), item('b', null, json('mina')), item('c', null, json('alex')), item('bad', null, 'plain'), item('expired', null, json('expired'))])
  // Atelier's OAuth broker: `connectAccount` is the person allowing the consent page; the same account keeps one id.
  p.broker = { grants: new Map(), calls: [], fail: null, stale: false }
  p.hosts = []
  p.origin = { taskId: 't1', projectId: 'one', task: 'Review', project: 'Example' }
  p.slides = []
  p.connectAccount = (account, { projectId = null, scopes = [p.scope] } = {}) => {
    const id = 'grant-' + account
    p.items[id] = { id, name: 'Google · ' + account, scope: projectId ? 'project' : 'global', projectId, projectName: projectId,
      value: JSON.stringify({ type: 'atelier_oauth', provider: 'google', account: account + '@example.invalid', scopes }) }
    p.broker.grants.set(id, { account, scopes, status: 'ok' })
    return id
  }
  const brokerView = (id) => {
    const grant = p.broker.grants.get(id)
    if (!grant || !p.items[id]) return null
    return { id, provider: 'google', account: grant.account + '@example.invalid', scopes: grant.scopes, status: grant.status,
      missingScopes: [p.scope, require('./operations.cjs').scope].filter(scope => !grant.scopes.includes(scope)) }
  }
  /** `author` writes on a deck now; `minutes` moves it into the past. */
  p.say = (id, name, author, minutes = 0) =>
    p.decks[id].comments.push({ id: name, author, createdTime: new Date(Date.now() - minutes * 60_000).toISOString() })
  t.mock.method(global, 'fetch', async (url, options) => {
    const u = new URL(url)
    p.hosts.push(u.hostname)
    if (u.hostname === 'slides.googleapis.com') {
      p.slides.push({ u, options })
      return Response.json({ presentationId: 'example-01' })
    }
    if (u.hostname === 'oauth2.googleapis.com') {
      assert.equal(options.body.get('grant_type'), 'refresh_token')
      const account = options.body.get('refresh_token')
      if (account === 'expired') return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ access_token: account, scope: p.scope })
    }
    assert.equal(u.hostname, 'www.googleapis.com')
    const account = options.headers.Authorization.slice(7), path = u.pathname.replace('/drive/v3/', '')
    if (account === 'stale') return Response.json({}, { status: 401 })
    if (path === 'about') return Response.json({ user: { emailAddress: account + '@example.invalid', permissionId: account } })
    if (path === 'files')
      return Response.json({ files: Object.entries(p.decks).filter(([, d]) => (u.searchParams.get('q').includes('in owners') ? d.readers[0] === account : d.readers.includes(account))).map(([id, d]) => ({ id, ownedByMe: d.readers[0] === account })) })
    const d = p.decks[path.split('/')[1]]
    if (!d?.readers.includes(account)) return Response.json({}, { status: 404 })
    p.reads.push([account, path.split('/')[1]])
    await p.hold
    const from = Date.parse(u.searchParams.get('startModifiedTime'))
    return Response.json({
      comments: d.comments.filter((c) => Date.parse(c.createdTime) >= from).map(({ author, ...c }) => ({ ...c, author: typeof author === 'object' ? author : { me: author === account } })),
    })
  })
  activate({
    id: 'sync',
    onDispose: (fn) => (p.dispose = fn),
    commands: { register: (name, fn) => (p.commands[name.slice(5)] = fn), ValidationError: Error },
    workspace: {
      fromOwnView: () => p.view,
      currentTask: () => p.origin,
      verify: origin => assert.deepEqual(origin, p.origin),
      resume: async () => {},

      openStore: () => p.opened ? new DatabaseSync(':memory:') : (p.opened = true, db),
      secrets: { read: async (k) => p.secrets[k] ?? null, write: async (k, v) => { p.secrets[k] = v }, remove: (k) => delete p.secrets[k] },
      credentials: {
        describe: (k) => {
          if (!p.items[k]) return null
          const { value, ...rest } = p.items[k]
          return { ...rest, available: true }
        },
        read: async (k) => {
          if (!p.items[k]) throw { code: 'credential_not_granted' }
          return p.items[k].value
        },
        release: (k) => p.released.push(k),
      },
      oauth: {
        connection: brokerView,
        list: () => [...p.broker.grants.keys()].map(brokerView).filter(Boolean),
        accessToken: async (id, options) => {
          p.broker.calls.push([id, !!options?.fresh])
          const failure = (code) => Object.assign(new Error(code), { code })
          if (p.broker.fail) throw failure(p.broker.fail)
          const grant = brokerView(id)
          if (!grant) throw failure('credential_not_granted')
          if (grant.status === 'reauth') throw failure('oauth_reauth')
          if (grant.missingScopes.some(scope => !options?.requiredScopes || options.requiredScopes.includes(scope))) throw failure('oauth_scope_missing')
          const token = p.broker.stale && !options?.fresh ? 'stale' : p.broker.grants.get(id).account
          return { token, expiresAt: Date.now() + 3600_000, provider: 'google', account: grant.account, scopes: grant.scopes }
        },
      },
      intake: {
        projects: () => [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }],
        authorize: (project, on) => (on ? p.grants.add(project) : p.grants.delete(project)),
        watched: ({ projectId }) => (p.watched[projectId] || []).map((id) => 'https://docs.google.com/presentation/d/' + id + '/edit'),
        current: ({ projectId, key, target }) => p.routed.some(e => e.projectId === projectId && e.key === key && e.target === target),
        route: async (e) => {
          await new Promise((r) => setTimeout(r, 5))
          assert.ok(p.grants.has(e.projectId))
          p.routed.push(e)
          return { action: 'created', taskId: 'task' }
        },
        invalidate: (e) => p.dropped.push(e),
      },
    },
  })
  t.after(() => p.dispose())
  p.list = async () => (await p.commands.list()).connections
  p.idle = async () => {
    while ((await p.list()).some((c) => c.busy)) await new Promise((r) => setTimeout(r, 5))
  }
  p.round = async () => {
    await p.idle()
    for (const { id } of await p.list()) await p.commands.sync({ id })
    await p.idle()
  }
  p.got = () => p.routed.map((e) => [e.projectId, e.key]).sort()
  const scope = { owned: false, personal: false }
  p.enable = (id, projectId, more) => p.commands.configure({ id, projectId, ...scope, ...more, enabled: true })
  return p
}

test('each connection has its own vault item, account and destination project', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] }, pitch: { readers: ['mina'], comments: [] } }
  await p.commands.connect({ credential: 'a' })
  await p.commands.connect({ credential: 'b' })
  const [first, second] = await p.list()
  assert.deepEqual([first.email, first.projectId, first.enabled, first.credential.name], ['alex@example.invalid', 'one', false, 'A_GOOGLE'])
  assert.deepEqual([second.email, second.projectId, second.enabled], ['mina@example.invalid', null, false])
  await assert.rejects(p.enable(second.id, 'gone'), /選擇專案/)
  p.say('plan', 'old', 'kai', 60)
  await p.enable(first.id, 'one', { owned: true })
  await p.enable(second.id, 'two', { owned: true })
  await p.idle()
  p.say('plan', 'c1', 'kai')
  p.say('pitch', 'c2', 'kai')
  p.say('pitch', 'c3', 'mina')
  await p.round()
  await p.round()
  assert.deepEqual(p.got(), [
    ['one', 'slides:alex:plan:c1:root'],
    ['two', 'slides:mina:pitch:c2:root'],
  ])
  assert.deepEqual(p.dropped.map((e) => [e.projectId, e.key]), [['two', 'slides:mina:pitch:c3:root']])
  assert.doesNotMatch(JSON.stringify([await p.list(), p.db.prepare('SELECT data FROM connections').all()]), /secret|refresh_token/)
})

test('two connections to one project deliver a watched deck once, and one that cannot open it is no failure', async (t) => {
  const p = installed(t)
  p.decks = { shared: { readers: ['alex', 'mina'], comments: [] }, plan: { readers: ['alex'], comments: [] } }
  p.watched.one = ['shared', 'plan']
  for (const credential of ['a', 'b']) await p.commands.connect({ credential })
  for (const c of await p.list()) await p.enable(c.id, 'one')
  await p.idle()
  p.say('shared', 'c1', 'kai')
  p.say('plan', 'c2', 'kai')
  await p.round()
  await p.round()
  assert.deepEqual(p.routed.map((e) => e.scope).sort(), ['plan', 'shared'].map((id, i) => `https://docs.google.com/presentation/d/${id}/edit?disco=c${2 - i}`))
  assert.deepEqual((await p.list()).map((c) => c.status.failures), [0, 0])
})

test('another project gets only what comes next, without losing or repeating a comment', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] }, theirs: { readers: ['mina', 'alex'], comments: [] } }
  p.watched.two = ['theirs']
  await p.commands.connect({ credential: 'a' })
  const [{ id }] = await p.list()
  await p.enable(id, 'one', { owned: true })
  await p.idle()
  p.say('plan', 'c1', 'kai')
  await p.round()
  p.say('plan', 'c2', 'kai')
  p.say('theirs', 'before', 'kai')
  await new Promise((r) => setTimeout(r, 5))
  await p.enable(id, 'two', { owned: true })
  assert.deepEqual([...p.grants], ['two'])
  await p.idle()
  p.say('theirs', 'after', 'kai')
  await p.round()
  assert.deepEqual(p.got(), [
    ['one', 'slides:alex:plan:c1:root'],
    ['two', 'slides:alex:plan:c2:root'],
    ['two', 'slides:alex:theirs:after:root'],
  ])
})

test('a wider scope starts now, and a change during a round applies at once', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] }, watched: { readers: ['mina', 'alex'], comments: [] } }
  p.watched.one = ['watched']
  await p.commands.connect({ credential: 'a' })
  const [{ id }] = await p.list()
  await p.enable(id, 'one')
  await p.idle()
  p.say('plan', 'early', 'kai')
  p.say('watched', 'c1', 'kai')
  let release
  p.hold = new Promise((r) => (release = r))
  await p.commands.sync({ id })
  await new Promise((r) => setTimeout(r, 5))
  await p.enable(id, 'one', { owned: true })
  release()
  await p.idle()
  assert.ok(p.reads.some(([, deckId]) => deckId === 'plan'))
  p.say('plan', 'c2', 'kai')
  await p.round()
  assert.deepEqual(p.got().map(([, key]) => key), ['slides:alex:plan:c2:root', 'slides:alex:watched:c1:root'])
})

test('grants end with the last connection that uses them, and removal clears what was read', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex', 'mina'], comments: [] } }
  p.watched.one = ['plan']
  for (const credential of ['a', 'b']) await p.commands.connect({ credential })
  const [first, second] = await p.list()
  for (const c of [first, second]) await p.enable(c.id, 'one')
  await p.commands.configure({ id: first.id, enabled: false })
  assert.deepEqual([...p.grants], ['one'])
  await p.round()
  await p.commands.disconnect({ id: second.id })
  assert.deepEqual([[...p.grants], p.released], [[], ['b']])
  await p.idle()
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(p.db.prepare('SELECT count(*) n FROM connection_cursors WHERE connection=?').get(second.id).n, 0)
  assert.deepEqual((await p.list()).map((c) => [c.id, c.enabled]), [[first.id, false]])
})

test('replacing an item keeps the account, and a refused item is released', async (t) => {
  const p = installed(t)
  await p.commands.connect({ credential: 'a' })
  const [{ id }] = await p.list()
  await assert.rejects(p.commands.connect({ credential: 'bad' }), /refresh_token/)
  await assert.rejects(p.commands.connect({ credential: 'expired' }), /失效/)
  await assert.rejects(p.commands.connect({ credential: 'missing' }), /重新選擇/)
  await assert.rejects(p.commands.connect({ credential: 'c' }), /已經連線/)
  await assert.rejects(p.commands.connect({ id, credential: 'b' }), /另一個/)
  assert.deepEqual(p.released, ['bad', 'expired', 'c', 'b'])
  await p.commands.connect({ id, credential: 'c' })
  assert.equal(p.released.at(-1), 'a')
  assert.deepEqual((await p.list()).map((c) => [c.id, c.projectId, c.credential.name]), [[id, 'one', 'C_GOOGLE']])
  await p.enable(id, 'one')
  await p.idle()
  // The value changed in the vault belongs to someone else, then the item is deleted.
  p.items.c.value = p.items.b.value
  await p.round()
  assert.match((await p.list())[0].status.error, /另一個/)
  delete p.items.c
  await p.round()
  const [gone] = await p.list()
  assert.deepEqual([gone.credential, gone.status.error], [null, '請重新選擇保管庫項目。'])
  p.scope = 'https://www.googleapis.com/auth/calendar'
  await assert.rejects(p.commands.connect({ id, credential: 'a' }), /唯讀權限/)
  p.view = false
  await assert.rejects(p.commands.list(), /設定操作/)
})

test('an installation from version 1 keeps running on its saved credentials until an item is picked', async (t) => {
  const db = new DatabaseSync(':memory:')
  const minutes = (n) => Date.now() - n * 60_000
  db.exec('CREATE TABLE binding(id INTEGER PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE cursors(file TEXT PRIMARY KEY, at INTEGER NOT NULL)')
  const old = { account: 'alex', email: 'alex@example.invalid', projectId: 'one', enabled: true, owned: true, personal: false, since: minutes(600) }
  db.prepare('INSERT INTO binding VALUES(1,?)').run(JSON.stringify(old))
  db.prepare('INSERT INTO cursors VALUES(?,?)').run('plan', minutes(30))
  const first = installed(t, { db, secrets: { oauth: { client_id: 'client', client_secret: 'secret', refresh_token: 'alex' } } })
  first.grants.add('one')
  first.decks = { plan: { readers: ['alex'], comments: [] } }
  first.say('plan', 'delivered', 'kai', 60)
  first.say('plan', 'waiting', 'kai', 10)
  await first.idle()
  assert.deepEqual(first.got(), [['one', 'slides:alex:plan:waiting:root']])
  const [{ id, saved, enabled, owned, projectId }] = await first.list()
  assert.deepEqual([saved, enabled, owned, projectId], [true, true, true, 'one'])
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('binding','cursors')").all(), [])
  await assert.rejects(first.commands.connect({ id, credential: 'b' }), /另一個/)
  await first.commands.configure({ id, enabled: false })
  await first.enable(id, 'one', { owned: true })
  assert.ok(first.secrets.oauth)

  await first.commands.connect({ id, credential: 'a' })
  assert.deepEqual(first.secrets, {})
  await first.round()
  const [now] = await first.list()
  assert.deepEqual([now.saved, now.credential.name, now.status.error, first.routed.length], [false, 'A_GOOGLE', undefined, 1])
})

test('version 1 without an account leaves no connection', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE binding(id INTEGER PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE cursors(file TEXT PRIMARY KEY, at INTEGER NOT NULL)')
  prepare(db)
  prepare(db)
  assert.equal(db.prepare('SELECT count(*) n FROM connections').get().n, 0)
})

test('the view waits for the host, opens a connection from the list, keeps edits during a refresh and picks items through Atelier', async (t) => {
  const { JSDOM } = require('jsdom')
  const fs = require('node:fs')
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  let refresh, hostState, held = null
  const subscribers = new Set()
  const activateView = (state) => {
    hostState = state
    for (const receive of subscribers) receive(state)
  }
  const connection = { id: 'one', email: config.email, projectId: 'sample', enabled: true, owned: false, personal: false, saved: true, credential: null, status: null, busy: false }
  connection.rules = [{ id: 'r1', projectId: 'sample', enabled: true, owned: false, personal: false }]
  const state = { projects: [{ id: 'sample', name: 'Sample' }, { id: 'other', name: 'Other' }], connections: [connection] }
  const calls = [], plain = (value) => JSON.parse(JSON.stringify(value))
  w.setInterval = (fn) => ((refresh ??= fn), 1)
  w.atelierView = {
    onState(fn) {
      subscribers.add(fn)
      if (hostState) fn(hostState)
      return () => subscribers.delete(fn)
    },
    requestHost: async (name, value) => (calls.push([name, plain(value)]), { id: 'grant' }),
    call: async (name, args) => {
      const op = name.split('.')[1]
      calls.push([op, plain(args)])
      if (op === 'list') return held ? new Promise((r) => (held = r)) : plain(state)
    },
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const settle = () => new Promise((r) => setTimeout(r, 20))
  const find = (selector) => w.document.querySelector(selector)
  const button = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === text)
  for (let i = 0; i < 100 && !refresh; i++) await settle()
  assert.deepEqual(calls, [])
  activateView({ active: true })
  for (let i = 0; i < 100 && !find('[data-part=connection-row]'); i++) await settle()
  assert.equal(find('[data-settings-title] h1').textContent, 'Google 簡報')
  assert.equal(w.document.documentElement.hasAttribute('data-settings-titled'), false)
  activateView({ active: true, params: { settingsTitleVisible: '1' } })
  assert.equal(w.document.documentElement.hasAttribute('data-settings-titled'), true)
  assert.equal(find('[data-part=connection-row]').textContent, config.email + '1 條同步規則同步中')
  assert.equal(find('select'), null)
  find('[data-part=connection-row]').click()
  for (let i = 0; i < 100 && !find('[data-part=comment-rules] button'); i++) await settle()
  find('[data-part=comment-rules] button').click()
  for (let i = 0; i < 100 && !find('select'); i++) await settle()
  assert.match(w.document.body.textContent, /先前輸入的授權/)
  const box = find('[name=owned]')
  box.click()
  held = true
  refresh()
  await settle()
  assert.equal(find('[role=status]'), null)
  const answer = held
  held = null
  answer(plain({ ...state, connections: [{ ...connection, rules: [{ ...connection.rules[0], busy: true }], busy: true }] }))
  await settle()
  assert.equal(find('[name=owned]'), box)
  assert.ok(box.checked)
  activateView({ active: true, locale: 'en' })
  for (let i = 0; i < 100 && !button('Save'); i++) await settle()
  assert.equal(find('[data-part=connection-back]').textContent, 'Connected accounts')
  assert.equal(find('[data-part=connection-back]').getAttribute('aria-label'), 'Back to Connected accounts')
  assert.equal(find('[name=owned]'), box)
  assert.ok(box.checked)
  assert.equal(calls.filter(([op]) => op === 'list').length, 2)
  button('Save').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => op === 'configure'), [['configure', { id: 'one', rule: 'r1', label: '', fileId: null, projectId: 'sample', owned: true, personal: false, enabled: true }]])
  button('Switch to a vault item').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => op === 'pick-credential').length, 1)
  assert.deepEqual(calls.filter(([op]) => op === 'connect'), [['connect', { id: 'one', credential: 'grant' }]])
  // 重新連接 signs in with Atelier's dialog, pinned to the connection's account; the page is in English by now.
  button('Reconnect').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => op === 'connect-account'), [['connect-account', { provider: 'google', title: 'Connect Google account', account: config.email }]])
  assert.deepEqual(calls.filter(([op]) => op === 'connect').at(-1), ['connect', { id: 'one', credential: 'grant' }])
})

test('the list connects a Google account with one press and offers the vault JSON beside it', async (t) => {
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
  const state = { projects: [{ id: 'one', name: 'One' }], connections: [] }
  w.setInterval = () => 1
  w.atelierView = {
    onState(fn) {
      subscribers.add(fn)
      if (hostState) fn(hostState)
      return () => subscribers.delete(fn)
    },
    requestHost: async (name, value) => (calls.push([name, plain(value)]), { id: 'grant-alex', provider: 'google', account: 'alex@example.invalid' }),
    call: async (name, args) => {
      const op = name.split('.')[1]
      calls.push([op, plain(args)])
      if (op === 'connect') {
        state.connections = [{ id: 'c1', rules: [], canCreate: true, kind: 'account', email: 'alex@example.invalid', projectId: null, enabled: false, owned: false, personal: false,
          saved: false, credential: { id: 'grant-alex', name: 'Google · alex', projectName: null }, reauth: false, status: null, busy: false }]
        return { id: 'c1' }
      }
      if (op === 'create') return { url: 'https://docs.google.com/presentation/d/sample/edit' }
      if (op === 'list') return plain(state)
    },
  }
  w.CSS = { supports: () => false, escape: value => value }
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const settle = () => new Promise((r) => setTimeout(r, 20))
  const button = (text) => [...w.document.querySelectorAll('button')].find((b) => b.textContent === text)
  activateView({ active: true })
  for (let i = 0; i < 100 && !button('連接 Google 帳號'); i++) await settle()
  assert.equal(button('連接 Google 帳號').dataset.variant, 'primary')
  assert.ok(button('用授權 JSON 新增連線'))
  button('連接 Google 帳號').click()
  for (let i = 0; i < 100 && !button('新增同步規則'); i++) await settle()
  button('新增同步規則').click()
  for (let i = 0; i < 100 && !w.document.querySelector('select'); i++) await settle()
  assert.match(w.document.querySelector('h1').textContent, /alex@example\.invalid/)
  assert.doesNotMatch(w.document.body.textContent, /授權 JSON/)
  assert.deepEqual(calls.filter(([op]) => op !== 'list'), [
    ['connect-account', { provider: 'google', title: '連接 Google 帳號' }],
    ['connect', { credential: 'grant-alex' }],
  ])
  const input = w.document.querySelector('.google-create input')
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(input, 'Roadmap')
  input.dispatchEvent(new w.Event('input', { bubbles: true }))
  await settle()
  const deck = w.document.querySelector('[name=fileId]')
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(deck, 'pitch')
  deck.dispatchEvent(new w.Event('input', { bubbles: true }))
  const draftProject = w.document.querySelector('[name=projectId]')
  draftProject.value = 'one'
  draftProject.dispatchEvent(new w.Event('change', { bubbles: true }))
  await settle()
  assert.equal(button('啟用同步').disabled, false)
  button('新增簡報').click()
  await settle()
  assert.equal(w.document.querySelector('[name=projectId]').value, 'one')
  assert.equal(calls.some(([op]) => op === 'configure'), false)
  assert.equal(w.document.querySelector('[name=fileId]').value, 'pitch')
  button('啟用同步').click()
  await settle()
  assert.deepEqual(calls.filter(([op]) => op === 'configure'), [['configure', {
    id: 'c1', rule: null, label: '', fileId: 'pitch', projectId: 'one', enabled: true, owned: false, personal: false,
  }]])
  assert.deepEqual(calls.filter(([op]) => op === 'create'), [['create', { id: 'c1', title: 'Roadmap' }]])
  assert.equal(w.document.querySelector('.google-create a').href, 'https://docs.google.com/presentation/d/sample/edit')
})

test('an account connected through Atelier reads Drive with broker tokens and connects once', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] } }
  const grant = p.connectAccount('alex', { projectId: 'one' })
  const { id } = await p.commands.connect({ credential: grant })
  const [c] = await p.list()
  assert.deepEqual([c.id, c.kind, c.email, c.projectId, c.reauth, c.credential.name], [id, 'account', 'alex@example.invalid', 'one', false, 'Google · alex'])
  await p.enable(id, 'one', { owned: true })
  await p.idle()
  p.say('plan', 'c1', 'kai')
  await p.round()
  assert.deepEqual(p.got(), [['one', 'slides:alex:plan:c1:root']])
  assert.equal(p.hosts.includes('oauth2.googleapis.com'), false)
  // The same account comes back with the same id: the connection refreshes, nothing is released.
  assert.deepEqual(await p.commands.connect({ credential: grant }), { id })
  assert.equal((await p.list()).length, 1)
  assert.deepEqual(p.released, [])
  // An authorized-user JSON of the same account cannot add it twice.
  await assert.rejects(p.commands.connect({ credential: 'c' }), /已經連線/)
  // A token Google refuses is replaced once with a fresh one.
  p.broker.stale = true
  p.say('plan', 'c2', 'kai')
  await p.round()
  assert.deepEqual(p.got().length, 2)
  assert.ok(p.broker.calls.some(([, fresh]) => fresh))
  await p.commands.disconnect({ id })
  assert.deepEqual(p.released, ['c', grant])
})

test('an account connection that lost its grant or scope asks to reconnect the same account', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] } }
  const grant = p.connectAccount('alex')
  const { id } = await p.commands.connect({ credential: grant })
  await p.enable(id, 'one')
  await p.idle()
  p.broker.fail = 'oauth_reauth'
  await p.round()
  const [lapsed] = await p.list()
  assert.deepEqual([lapsed.reauth, lapsed.status.error], [true, 'Google 授權已失效，請重新連接。'])
  p.broker.fail = null
  await p.commands.connect({ id, credential: grant })
  await p.round()
  assert.deepEqual([(await p.list())[0].reauth, (await p.list())[0].status.error], [false, undefined])
  p.broker.grants.get(grant).status = 'reauth'
  assert.equal((await p.list())[0].reauth, true)
  // Another account is refused on 重新連接; a new account without Drive read is refused and given back.
  p.broker.grants.get(grant).status = 'ok'
  await assert.rejects(p.commands.connect({ id, credential: p.connectAccount('mina') }), /另一個/)
  await assert.rejects(p.commands.connect({ credential: p.connectAccount('kai', { scopes: [] }) }), /Drive 唯讀權限/)
  assert.deepEqual(p.released, ['grant-mina', 'grant-kai'])
})

test('an older connection of the account moves onto the Atelier connection and keeps its place', async (t) => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] } }
  await p.commands.connect({ credential: 'a' })
  const [{ id }] = await p.list()
  await p.enable(id, 'two', { owned: true })
  await p.idle()
  p.say('plan', 'c1', 'kai')
  await p.round()
  const moved = await p.commands.connect({ credential: p.connectAccount('alex') })
  assert.deepEqual(moved, { id })
  const [c] = await p.list()
  assert.deepEqual([c.kind, c.projectId, c.enabled, c.owned], ['account', 'two', true, true])
  assert.deepEqual(p.released, ['a'])
  p.say('plan', 'c2', 'kai')
  await p.round()
  assert.deepEqual(p.got(), [['two', 'slides:alex:plan:c1:root'], ['two', 'slides:alex:plan:c2:root']])
})

test('create without comment sync and edit only the approved deck in the account’s project', async t => {
  const p = installed(t)
  const grant = p.connectAccount('alex', { projectId: 'one', scopes: [p.scope, require('./operations.cjs').scope] })
  const { id } = await p.commands.connect({ credential: grant })
  const [connection] = await p.list()
  assert.equal(connection.enabled, false)
  assert.ok(connection.canCreate)
  assert.deepEqual(await p.commands.create({ id, title: '  Sprint  ', body: { title: 'Other' } }),
    { url: 'https://docs.google.com/presentation/d/example-01/edit' })
  assert.equal(p.slides[0].u.pathname, '/v1/presentations')
  assert.equal(p.slides[0].options.method, 'POST')
  assert.deepEqual(JSON.parse(p.slides[0].options.body), { title: 'Sprint' })
  p.view = false
  await assert.rejects(p.commands.create({ id, title: 'Other' }), /設定操作/)
  const request = { operation: 'presentations.batchUpdate', path: { presentationId: 'example-01' },
    body: { requests: [{ createSlide: {} }] }, key: 'slide' }
  p.origin.projectId = 'two'
  assert.deepEqual((await p.commands['agent.operations']()).accounts, [])
  await assert.rejects(p.commands['agent.request'](request))
  p.origin.projectId = 'one'
  const info = await p.commands['agent.operations']()
  assert.equal(info.operations.length, 5)
  assert.deepEqual(info.accounts.map(c => c.account), ['alex@example.invalid'])
  const draft = await p.commands['agent.request'](request)
  assert.equal(draft.state, 'pending')
  await assert.rejects(p.commands.review({ id: draft.id, approve: true }))
  assert.equal(p.slides.length, 1)
  p.view = true
  assert.equal((await p.commands.review({ id: draft.id, approve: true })).state, 'completed')
  await assert.rejects(p.commands.review({ id: draft.id, approve: true }))
  assert.equal(p.slides.length, 2)
  const { u, options } = p.slides[1]
  assert.equal(u.pathname, '/v1/presentations/example-01:batchUpdate')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(JSON.parse(options.body), request.body)
  assert.deepEqual((await p.commands['agent.result']({ id: draft.id })).result, { presentationId: 'example-01' })
})

test('Drive-only legacy consent cannot write, and a pending request cannot switch account', async t => {
  const p = installed(t)
  const grant = p.connectAccount('alex')
  const { id } = await p.commands.connect({ credential: grant })
  assert.equal((await p.list())[0].canCreate, false)
  await assert.rejects(p.commands.create({ id, title: 'Sample' }))
  assert.equal(p.slides.length, 0)
  p.broker.grants.get(grant).scopes.push(require('./operations.cjs').scope)
  const proposal = await p.commands['agent.request']({ key: 'new', operation: 'presentations.create', body: { title: 'Test' } })
  p.broker.grants.get(grant).account = 'another'
  await assert.rejects(p.commands.review({ id: proposal.id, approve: true }))
  assert.equal(p.slides.length, 0)
})

test('Slides routes each selected presentation independently, including while a broad rule is enabled', async t => {
  const p = installed(t)
  p.decks = { plan: { readers: ['alex'], comments: [] }, pitch: { readers: ['alex'], comments: [] } }
  p.watched.one = ['plan', 'pitch']
  await p.commands.connect({ credential: 'c' })
  const [{ id }] = await p.list()
  await p.enable(id, 'one', { rule: null, fileId: null, owned: true })
  const specific = { rule: null, fileId: 'https://docs.google.com/presentation/d/pitch/edit#slide=id.x' }
  await assert.rejects(p.enable(id, 'two'), /重新整理/)
  await p.enable(id, 'two', specific)
  await p.idle()
  const [broad, exact] = (await p.list())[0].rules
  assert.equal(exact.fileId, 'pitch')
  assert.equal(broad.status.scanned, 1)
  assert.equal(exact.status.scanned, 1)
  await assert.rejects(p.enable(id, 'one', { rule: null, fileId: 'pitch' }), /已有同步規則/)
  await assert.rejects(p.enable(id, 'two', { rule: null, fileId: 'https://example.invalid/pitch' }), /簡報連結/)
  await assert.rejects(p.commands.configure({ id, rule: 'foreign', remove: true }), /重新整理/)
  await assert.rejects(p.commands.sync({ id, rule: 'foreign' }), /重新整理/)
  p.say('plan', 'one', 'kai')
  p.say('pitch', 'two', 'kai')
  await p.commands.sync({ id, rule: exact.id })
  await p.idle()
  assert.deepEqual(p.got(), [['two', 'slides:alex:pitch:two:root']])
  await p.round()
  await p.round()
  assert.deepEqual(p.got(), [['one', 'slides:alex:plan:one:root'], ['two', 'slides:alex:pitch:two:root']])
  await p.commands.configure({ id, rule: exact.id, enabled: false })
  p.say('pitch', 'paused', 'kai')
  await p.round()
  assert.equal(p.routed.length, 2)
  assert.deepEqual([...p.grants], ['one'])
  await p.enable(id, 'two', { ...specific, rule: exact.id })
  await p.idle()
  assert.equal(p.routed.length, 2)
  await p.commands.configure({ id, rule: exact.id, remove: true })
  await p.idle()
  assert.equal(p.routed.length, 2)
  assert.deepEqual((await p.list())[0].rules.map(r => r.id), [broad.id])
  assert.deepEqual(p.released, [])
  assert.deepEqual([...p.grants], ['one'])
  assert.equal(p.db.prepare('SELECT COUNT(*) n FROM connection_cursors WHERE connection=?').get(exact.id).n, 0)
  await p.commands.disconnect({ id })
  assert.deepEqual(p.released, ['c'])
  assert.equal(p.db.prepare('SELECT COUNT(*) n FROM connection_cursors').get().n, 0)
})

test('classify comments and replies in memory, consume ignored events and retain self invalidation', async t => {
  const store = connectionStore(t)
  const comments = [message('test.second', 1, { content: 'thanks', replies: [
    message('response', 2, { content: 'hello' }),
    message('question', 3, { content: 'private words' }),
    message('mine', 4, { author: { me: true } }),
  ] })]
  let fields
  const client = { ...config, get: async (_, q) => { fields = q.fields; return { comments } } }
  const checked = [], routed = [], dropped = []
  const intake = {
    messageCategory: text => ({ thanks: '致謝', hello: '閒聊' })[text] ?? null,
    ignored: input => { checked.push(input); return input.category === '致謝' },
    route: event => { routed.push(event); return { action: 'created' } },
    invalidate: event => dropped.push(event),
  }
  const run = () => round({ client, config: { ...config, fileId: 'deck' }, intake, store })
  assert.deepEqual(await run(), { delivered: 2, failures: 0, scanned: 1 })
  assert.equal(fields.match(/\bcontent\b/g).length, 2)
  assert.deepEqual(checked, ['致謝', '閒聊', null].map(category => ({ projectId: 'sample', url: thread, category })))
  assert.equal(routed[0].messageCategory, '閒聊')
  assert.ok(!('messageCategory' in routed[1]))
  assert.equal(dropped.length, 1)
  assert.doesNotMatch(JSON.stringify([routed, dropped]), /private words|hello|content":"thanks"/)
  assert.ok(store.cursor('deck'))
  store.restart()
  delete intake.ignored
  assert.equal((await run()).delivered, 0)
})

test('auto-skip offers verified authors only and ignores exactly one discussion without hiding self replies', async t => {
  const p = installed(t)
  p.decks = { deck: { readers: ['alex'], comments: [] } }
  await p.commands.connect({ credential: 'a' })
  const [{ id }] = await p.list()
  await p.enable(id, 'one', { owned: true })
  await p.idle()
  p.say('deck', 'topic', { displayName: 'Casey' })
  p.say('deck', 'second', { displayName: 'Casey', permissionId: '123456' })
  await p.round()
  const sources = p.routed.map(({ projectId, key, target }) => ({ projectId, key, target, taskId: 'task' }))
  const skip = p.commands.skipRules
  const [topic, second, ...bad] = await skip({ op: 'options', sources: [
    ...sources, { ...sources[0], taskId: 'different' }, { ...sources[1], target: sources[0].target },
    { ...sources[1], key: sources[1].key.replace(':root', ':forged') },
  ] })
  assert.deepEqual(bad, [[], [], []])
  assert.deepEqual(topic.map(o => o.kind), ['file', 'thread'])
  assert.deepEqual(second.map(o => o.kind), ['sender', 'file', 'fileSender', 'thread'])
  assert.equal(second[0].subject, '123456')
  assert.match(second[0].label, /Casey/)
  assert.doesNotMatch(JSON.stringify([await p.list(), p.routed]), /Casey|123456|commentReceipts/)
  await assert.rejects(skip({ op: 'add', source: sources[0], ...second[0] }))
  const { id: rule } = await skip({ op: 'add', source: sources[0], ...topic[1] })
  const comments = p.decks.deck.comments
  comments[0].replies = [message('skip', Date.now()), message('self', Date.now(), { author: { me: true } })]
  comments[1].replies = [message('keep', Date.now())]
  await p.round()
  assert.equal(p.routed.length, 3)
  assert.match(p.routed.at(-1).key, /:second:keep$/)
  assert.equal(p.dropped.length, 1)
  await skip({ op: 'remove', id: rule })
  comments[0].replies.push(message('new', Date.now()))
  await p.round()
  assert.equal(p.routed.length, 4)
  assert.match(p.routed.at(-1).key, /:topic:new$/)
  assert.equal(p.dropped.length, 1)
  // Pre-upgrade drafts have no receipt. Only exact host-confirmed document scopes are safe.
  const account = JSON.parse(p.db.prepare('SELECT data FROM connections WHERE id=?').get(id).data)
  delete account.commentReceipts
  p.db.prepare('UPDATE connections SET data=? WHERE id=?').run(JSON.stringify(account), id)
  const [prior, unverified] = await skip({ op: 'options', sources: [sources[1],
    { ...sources[1], key: sources[1].key.replace(':root', ':unknown') }] })
  assert.deepEqual(prior.map(o => o.kind), ['file', 'thread'])
  assert.deepEqual(unverified, [])
})
