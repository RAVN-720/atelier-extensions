const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { events, poll, activate } = require('./index.cjs')

const config = {
  projectId: 'sample',
  account: '12345',
  email: 'user@example.invalid',
  since: 0,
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
  assert.deepEqual(
    rows.map((row) => row.at),
    [1, 2, 4, 5, 6],
  )
  assert.equal(rows[2].self, true)
  assert.equal(rows.at(-1).title, 'Google 簡報留言重新開啟')
  assert.ok(rows.every((row) => !row.content.includes('untrusted text')))
  assert.equal(events({ ...file, comments }, { ...config, personal: false }, []).length, 0)
})

test('paginate, verify identity, invalidate own replies and retry failed file without advancing its cursor', async () => {
  const calls = [],
    cursors = new Map()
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
  await assert.rejects(poll({ ...client, account: 'another' }, config, intake, cursors, () => true))
  const result = await poll(client, config, intake, cursors, () => true)
  assert.deepEqual(result, { delivered: 1, failures: 1, scanned: 2 })
  assert.deepEqual(calls, [
    ['route', 1],
    ['self', 3],
  ])
  assert.ok(cursors.has('deck'))
  assert.ok(!cursors.has('other'))
})

test('only own admin view, verified account and pinned project can enable intake', async (t) => {
  const commands = {},
    secrets = new Map(),
    grants = []
  let allowed = false,
    account = config.account,
    dispose
  const ws = {
    openStore: () => new DatabaseSync(':memory:'),
    fromOwnView: () => allowed,
    secrets: { write: (k, v) => secrets.set(k, v), read: (k) => secrets.get(k) },
    intake: {
      projects: () => [{ id: 'sample' }, { id: 'other' }],
      authorize: (p, v) => grants.push([p, v]),
      watched: () => [deck],
      route() {},
    },
  }
  let renewals = 0,
    reads = 0
  t.mock.method(global, 'fetch', async (url, options) => {
    const u = new URL(url)
    if (u.hostname === 'oauth2.googleapis.com') {
      assert.equal(options.body.get('grant_type'), 'refresh_token')
      assert.equal(options.body.get('refresh_token'), 'token')
      return Response.json({
        access_token: 'opaque-' + ++renewals,
        scope: 'https://www.googleapis.com/auth/drive.readonly',
      })
    }
    assert.equal(options.headers.Authorization, 'Bearer opaque-' + renewals)
    assert.equal(u.hostname, 'www.googleapis.com')
    if (u.pathname.endsWith('/about'))
      return Response.json({ user: { emailAddress: config.email, permissionId: account } })
    if (u.pathname.endsWith('/files')) return Response.json({ files: [] })
    assert.ok(u.pathname.endsWith('/files/deck/comments'))
    assert.match(u.searchParams.get('fields'), /replies.*mentionedEmailAddresses,action/)
    reads++
    return Response.json({ comments: [] })
  })
  activate({
    workspace: ws,
    id: 'sample',
    onDispose: (fn) => (dispose = fn),
    commands: { ValidationError: Error, register: (k, f) => (commands[k.split('.')[1]] = f) },
  })
  t.after(() => dispose())
  const grant = { client_id: 'client', client_secret: 'secret', refresh_token: 'token' }
  await assert.rejects(commands.connect(grant))
  allowed = true
  await commands.connect(grant)
  assert.equal((await commands.list()).enabled, undefined)
  assert.equal((await commands.list()).refresh_token, undefined)
  await commands.configure({ ...config, enabled: true })
  await assert.rejects(commands.configure({ ...config, enabled: true, projectId: 'other' }))
  await commands.sync()
  await commands.sync()
  assert.equal(reads, 2)
  assert.equal(renewals, 3)
  account = '56789'
  await commands.sync()
  assert.equal((await commands.list()).status.error, true)
  assert.equal(reads, 2)
  await assert.rejects(commands.connect(grant))
  await commands.configure({ ...config, enabled: false })
  assert.deepEqual(grants, [
    ['sample', true],
    ['sample', false],
  ])
})

test('the view keeps confirmed content and scope edits during background refresh', async (t) => {
  const { JSDOM } = require('jsdom')
  const fs = require('node:fs')
  const dom = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  t.after(() => w.close())
  let refresh, resolve
  const state = { email: config.email, supported: true, projects: [{ id: 'sample', name: 'Sample' }] }
  const calls = []
  w.setInterval = (fn) => {
    refresh = fn
    return 1
  }
  w.atelierView = {
    call: async (name, args) => {
      if (name.endsWith('.list')) return resolve === undefined ? state : new Promise((r) => (resolve = r))
      calls.push(JSON.parse(JSON.stringify(args)))
    },
  }
  w.eval(fs.readFileSync(__dirname + '/dist/view.js', 'utf8'))
  const find = (selector) => w.document.querySelector(selector)
  for (let i = 0; i < 100 && !find('select'); i++) await new Promise((r) => setTimeout(r, 10))
  find('select').value = 'sample'
  const box = find('[name=owned]')
  box.click()
  resolve = null
  const pending = refresh()
  assert.equal(find('[role=status]'), null)
  assert.ok(w.document.body.textContent.includes(config.email))
  resolve({ ...state })
  await pending
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(find('[name=owned]'), box)
  assert.ok(box.checked)
  find('form button[type=submit]').click()
  assert.deepEqual(calls, [{ projectId: 'sample', enabled: true, owned: true, personal: false }])
})
