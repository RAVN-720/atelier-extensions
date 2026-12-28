'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createNotion } = require('./notion.cjs')
const { createStore, round } = require('./sync.cjs')
const { activate } = require('./index.cjs')

const id = (n, letter = 'a') => String(n).padStart(32, letter)
const dashed = (v) => v.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
const [ME, BOT, OTHER] = [id(1, 'e'), id(2, 'e'), id(3, 'e')]
const start = Date.parse('2026-01-01T00:00:00.000Z')
const iso = (minutes) => new Date(start + minutes * 60_000).toISOString()
const link = (page) => 'https://app.notion.com/p/' + page

function world(t) {
  const w = { pages: {}, databases: {}, sources: {}, comments: {}, calls: [], fail: {}, now: start + 3_600_000 }
  w.add = (n, parent, fields = {}) =>
    (w.pages[id(n)] = {
      id: dashed(id(n)),
      last_edited_time: iso(0),
      created_by: { id: dashed(ME) },
      parent: typeof parent === 'number' ? { type: 'page_id', page_id: dashed(id(parent)) } : parent || { type: 'workspace', workspace: true },
      properties: { Name: { type: 'title', title: [{ plain_text: 'Page ' + n }] } },
      ...fields,
    })
  w.say = (page, block, discussion, comment, minutes, author = OTHER) =>
    (w.comments[page + '/' + block] ??= []).push({
      id: dashed(id(comment, 'c')),
      discussion_id: dashed(id(discussion, 'd')),
      created_time: iso(minutes),
      created_by: { id: dashed(author) },
      parent: block === page ? { type: 'page_id', page_id: page } : { type: 'block_id', block_id: block },
      rich_text: [{ plain_text: 'private words' }],
    })
  w.fetch = async (address, init) => {
    const u = new URL(address), path = u.pathname.slice(4)
    w.calls.push(path)
    assert.equal(init.headers.Authorization, 'Bearer sample')
    const [kind, key, extra] = path.split('/')
    if (w.fail[path]) return Response.json({ code: w.fail[path][1] }, { status: w.fail[path][0] })
    const found = (data) => (data ? Response.json(data) : Response.json({ code: 'object_not_found' }, { status: 404 }))
    if (path === 'users/me')
      return found({ id: BOT, type: 'bot', bot: { owner: { type: 'user', user: { id: ME, name: 'Sample' } }, workspace_name: 'Team' } })
    if (path === 'search') {
      const rows = Object.values(w.pages).sort((a, b) => Date.parse(b.last_edited_time) - Date.parse(a.last_edited_time))
      const from = Number(JSON.parse(init.body).start_cursor || 0)
      return found({ results: rows.slice(from, from + 3), has_more: rows.length > from + 3, next_cursor: String(from + 3) })
    }
    if (kind === 'pages' && extra === 'markdown') {
      const marks = Object.keys(w.comments)
        .filter((k) => k.startsWith(key + '/') && !k.endsWith('/' + key))
        .map((k) => `<span discussion-urls="discussion://${dashed(key)}/${dashed(k.split('/')[1])}/${dashed(id(1, 'd'))}">x</span>`)
      return found(w.pages[key] && { markdown: marks.join('\n') })
    }
    if (kind === 'pages') return found(w.pages[key])
    if (kind === 'databases') return found(w.databases[key])
    if (kind === 'data_sources') return found(w.sources[key])
    if (kind === 'comments') {
      const block = u.searchParams.get('block_id')
      return found({ results: Object.entries(w.comments).filter(([k]) => k.endsWith('/' + block)).flatMap(([, v]) => v) })
    }
    assert.fail('Unexpected request ' + path)
  }
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  w.store = createStore(db, 'one')
  w.client = createNotion({ token: 'sample', fetch: w.fetch, wait: async () => {} })
  w.routed = []
  w.dropped = []
  const intake = {
    route: async (e) => (w.routed.push(e), { taskId: 'task', action: 'created' }),
    invalidate: (e) => w.dropped.push(e),
  }
  w.intake = intake
  w.round = (config = {}) =>
    round({
      client: w.client, store: w.store, intake, now: (w.now += 300_000),
      config: { self: [ME, BOT], account: ME, projectId: 'project', ...config },
    })
  return w
}

test('an inline comment on an owned page is one event with the owned pages above it', async (t) => {
  const w = world(t)
  w.add(1)
  w.add(2, 1, { created_by: { id: dashed(BOT) } })
  w.add(3, undefined, { created_by: { id: OTHER } })
  w.say(id(2), id(50), 1, 1, 10)
  w.say(id(3), id(3), 9, 9, 10)
  assert.deepEqual(await w.round(), { delivered: 1, failures: 0, pages: 2 })
  await w.round()
  assert.equal(w.routed.length, 1)
  const [event] = w.routed
  assert.equal(event.recipient, ME)
  assert.equal(event.scope, link(id(2)) + '?d=' + id(1, 'd'))
  assert.equal(event.resource, link(id(2)))
  assert.deepEqual(event.parents, [link(id(1))])
  assert.equal(event.title, 'Notion 留言：Page 1')
  assert.match(event.content, new RegExp('"block":"' + id(50)))
  assert.doesNotMatch(event.content, /private words/)
  // A new comment arrives although the page's edit time is unchanged.
  w.say(id(2), id(50), 1, 2, 70)
  await w.round()
  assert.equal(w.routed.length, 2)
})

test('answered and own comments open nothing, an old unanswered one arrives; an own reply withdraws older drafts', async (t) => {
  const w = world(t)
  w.add(1)
  w.say(id(1), id(1), 1, 1, -500_000)
  w.say(id(1), id(1), 2, 2, 10)
  w.say(id(1), id(1), 2, 3, 11, BOT)
  w.say(id(1), id(1), 3, 4, 12, ME)
  await w.round()
  assert.deepEqual(w.routed.map((e) => e.at), [Date.parse(iso(-500_000))])
  assert.deepEqual(w.dropped.map((e) => e.at), [Date.parse(iso(11)), Date.parse(iso(12))])
  w.say(id(1), id(1), 2, 5, 70)
  await w.round()
  assert.deepEqual(w.routed.map((e) => e.at), [Date.parse(iso(-500_000)), Date.parse(iso(70))])
})

test('rows group under the owned page that holds their database; the group stops at pages of other people', async (t) => {
  const w = world(t)
  w.add(9, undefined, { created_by: { id: OTHER } })
  w.add(1, 9)
  w.databases[id(20)] = { title: [{ plain_text: 'Records' }], parent: { type: 'page_id', page_id: id(1) } }
  w.sources[id(21)] = { parent: { type: 'database_id', database_id: id(20) } }
  w.add(2, { type: 'data_source_id', data_source_id: id(21) })
  w.sources[id(23)] = { parent: { type: 'database_id', database_id: id(24) } }
  w.add(3, { type: 'data_source_id', data_source_id: id(23) })
  w.say(id(2), id(2), 1, 1, 10)
  w.say(id(3), id(3), 2, 2, 10)
  await w.round()
  assert.deepEqual(w.routed.map((e) => e.parents).sort((a, b) => a.length - b.length), [[], [link(id(20)), link(id(1))]])
})

test('listing pages again reads only new edits, and a daily full listing forgets removed pages', async (t) => {
  const w = world(t)
  for (let n = 1; n <= 7; n++) w.add(n, undefined, { last_edited_time: iso(n * 5) })
  assert.equal((await w.round()).pages, 7)
  delete w.pages[id(7)]
  w.add(8, undefined, { last_edited_time: iso(60) })
  w.calls = []
  assert.equal((await w.round()).pages, 7) // page 7 is gone when read, page 8 is new
  assert.equal(w.calls.filter((c) => c === 'search').length, 1)
  delete w.pages[id(6)]
  w.now += 90_000_000
  w.calls = []
  await w.round()
  assert.equal(w.calls.includes('pages/' + id(6) + '/markdown'), false)
})

test('one unreadable page does not stop the others, and a rejected token stops the round', async (t) => {
  const w = world(t)
  w.add(1)
  w.add(2)
  w.say(id(2), id(2), 1, 1, 10)
  w.fail['pages/' + id(1) + '/markdown'] = [400, 'validation_error']
  assert.deepEqual(await w.round(), { delivered: 1, failures: 1, pages: 2 })
  w.fail['pages/' + id(1) + '/markdown'] = [401, 'unauthorized']
  await assert.rejects(w.round(), { code: 'unauthorized' })
})

test('requests keep their distance and wait as long as Notion asks', async () => {
  let time = 0, tries = 0
  const waits = []
  const client = createNotion({
    token: 'sample',
    now: () => time,
    wait: async (ms) => (waits.push(ms), (time += Math.max(0, ms))),
    fetch: async () =>
      ++tries === 2 ? Response.json({ code: 'rate_limited' }, { status: 429, headers: { 'retry-after': '7' } }) : Response.json({ markdown: '' }),
  })
  await client.markdown(id(1))
  await client.markdown(id(1))
  assert.deepEqual(waits, [0, 500, 7000])
})

/** The package with fake vault items: token `sample` is one person, `other` another. */
function installed(t, w, db = new DatabaseSync(':memory:'), before, notifications) {
  const people = { sample: ME, other: OTHER }
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    const token = init.headers.Authorization.slice(7)
    if (address.endsWith('users/me') && p.bots?.[token])
      return Response.json({ id: BOT, type: 'bot', bot: {
        owner: { type: 'user', user: { id: ME, name: 'Sample' } }, workspace_name: 'Studio', workspace_id: p.bots[token],
      } })
    if (address.endsWith('users/me'))
      return people[token]
        ? Response.json({ id: people[token], type: 'person', name: token })
        : Response.json({ code: 'unauthorized' }, { status: 401 })
    return w.fetch(address, { ...init, headers: { ...init.headers, Authorization: 'Bearer sample' } })
  })
  const p = { commands: {}, secrets: {}, grants: new Set(), released: [], routed: [], view: true }
  p.items = {
    a: { id: 'a', name: 'A_TOKEN', scope: 'project', projectId: 'one', projectName: 'One', value: 'sample' },
    b: { id: 'b', name: 'B_TOKEN', scope: 'global', projectId: null, projectName: null, value: 'other' },
    c: { id: 'c', name: 'C_TOKEN', scope: 'global', projectId: null, projectName: null, value: 'sample' },
    bad: { id: 'bad', name: 'BAD_TOKEN', scope: 'global', projectId: null, projectName: null, value: 'expired' },
  }
  p.db = db
  if (before) Object.assign(p, { secrets: before.secrets, grants: before.grants, routed: before.routed })
  activate({
    id: 'atelier-notion-sync',
    onDispose: (fn) => (p.dispose = fn),
    commands: { register: (name, fn) => (p.commands[name.split('.')[1]] = fn), ValidationError: Error },
    workspace: {
      notifications,
      fromOwnView: () => p.view,
      openStore: () => db,
      secrets: { read: async k => p.secrets[k] ?? null, write: async (k, v) => { p.secrets[k] = v }, remove: k => delete p.secrets[k] },
      credentials: {
        describe: (k) => {
          if (!p.items[k]) return null
          const { value, ...item } = p.items[k]
          return { ...item, available: true }
        },
        read: async (k) => {
          if (!p.items[k]) throw { code: 'credential_not_granted' }
          return p.items[k].value
        },
        release: (k) => p.released.push(k),
      },
      intake: {
        projects: () => [{ id: 'one', name: 'One', workflows: [{ id: 'flow', name: 'Flow' }] }, { id: 'two', name: 'Two', workflows: [] }],
        authorize: (project, on) => (on ? p.grants.add(project) : p.grants.delete(project)),
        current: ({ projectId, key, target }) => p.routed.some(e => e.projectId === projectId && e.key === key && e.target === target),
        route: async (e) => {
          assert.ok(p.grants.has(e.projectId))
          p.routed.push(e)
          return { action: 'created', taskId: 'task' }
        },
        invalidate() {},
      },
    },
  })
  t.after(() => p.dispose())
  p.list = async () => (await p.commands.list()).connections
  p.idle = async () => {
    while ((await p.list()).some((c) => c.busy)) await new Promise((r) => setTimeout(r, 20))
  }
  return p
}

test('a lost Notion sign-in opens its connection once, excluding history, comments and denied pages', async t => {
  const w = world(t), posts = []
  w.add(1)
  w.say(id(1), id(1), 1, 1, 1)
  const p = installed(t, w, undefined, undefined, { post: input => posts.push(input) })
  await p.commands.connect({ credential: 'a' })
  const [{ id: key }] = await p.list()
  const sync = async () => { await p.commands.sync({ id: key }); await p.idle() }
  p.secrets = {} // Existing account, before notices were supported.
  p.items.a.value = 'expired'
  await p.commands.configure({ id: key, projectId: 'one', enabled: true })
  await p.idle()
  await sync()
  p.items.a.value = 'sample'
  await sync()
  assert.equal(p.routed.length, 1)
  w.fail.search = [403, 'restricted_resource']
  await sync()
  assert.deepEqual(posts, [])
  delete w.fail.search
  p.items.a.value = 'expired'
  await sync()
  await sync()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].kind, 'reconnect')
  assert.equal(posts[0].memberId, 'member_admin')
  assert.deepEqual(posts[0].target, {
    kind: 'view', viewId: 'atelier-notion-sync.connection', params: { connectionId: key }
  })
  const [settings, destination] = require('./package.json').contributes.views
  assert.equal(destination.id, posts[0].target.viewId)
  assert.equal(destination.slot, 'workspace.page')
  assert.equal(destination.script, settings.script)
  assert.deepEqual(destination.procedures, settings.procedures)
  assert.deepEqual(destination.hostRequests, settings.hostRequests)
  assert.doesNotMatch(JSON.stringify(posts), /private words|A_TOKEN|expired/)
  await p.commands.connect({ id: key, credential: 'c' })
  await p.idle()
  delete p.items.c
  await sync()
  assert.equal(posts.length, 2)
  assert.notEqual(posts[0].key, posts[1].key)
})

test('settings: each connection has its own vault item, account and destination project', async (t) => {
  const w = world(t)
  w.add(1)
  w.add(2, null, { created_by: { id: dashed(OTHER) } })
  w.say(id(1), id(1), 1, 1, 1)
  w.say(id(2), id(2), 2, 2, 2, ME)
  const p = installed(t, w)
  await p.commands.connect({ credential: 'a' })
  await p.commands.connect({ credential: 'b' })
  const [first, second] = await p.list()
  assert.deepEqual([first.name, first.projectId, first.enabled, first.credential.name], ['sample', 'one', false, 'A_TOKEN'])
  assert.deepEqual([second.name, second.projectId, second.enabled], ['other', null, false])
  await p.idle()
  assert.equal(p.routed.length, 0)
  await assert.rejects(p.commands.configure({ id: first.id, projectId: 'one', workflowId: 'other', enabled: true }), /工作流程/)
  await assert.rejects(p.commands.configure({ id: second.id, projectId: 'gone', enabled: true }), /選擇專案/)
  await p.commands.configure({ id: first.id, projectId: 'one', workflowId: 'flow', enabled: true })
  await p.commands.configure({ id: second.id, projectId: 'two', workflowId: '', enabled: true })
  await p.idle()
  assert.deepEqual(p.routed.map((e) => [e.projectId, e.workflowId, e.resource]).sort(), [
    ['one', 'flow', link(id(1))],
    ['two', undefined, link(id(2))],
  ])
  assert.equal(JSON.stringify(await p.commands.list()).includes('"sample"}'), false)
  assert.equal(p.db.prepare('SELECT group_concat(data) d FROM connections').get().d.includes('token'), false)
})

test('settings: grants end with the last connection that uses them, and removal clears what was read', async (t) => {
  const w = world(t)
  w.add(1)
  const p = installed(t, w)
  await p.commands.connect({ credential: 'a' })
  await p.commands.connect({ credential: 'b' })
  const [first, second] = await p.list()
  for (const c of [first, second]) await p.commands.configure({ id: c.id, projectId: 'one', enabled: true })
  await p.commands.configure({ id: second.id, projectId: 'two', enabled: true })
  assert.deepEqual([...p.grants], ['one', 'two'])
  await p.commands.configure({ id: second.id, projectId: 'one', enabled: true })
  assert.deepEqual([...p.grants], ['one'])
  await p.commands.configure({ id: first.id, projectId: 'one', enabled: false })
  assert.deepEqual([...p.grants], ['one'])
  await p.commands.disconnect({ id: second.id })
  await p.idle()
  assert.deepEqual([...p.grants], [])
  assert.deepEqual(p.released, ['b'])
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(p.db.prepare('SELECT count(*) n FROM connection_pages WHERE connection=?').get(second.id).n, 0)
  assert.equal((await p.list()).length, 1)
})

test('settings: replacing an item keeps the account, and a refused item is released', async (t) => {
  const p = installed(t, world(t))
  await p.commands.connect({ credential: 'a' })
  const [{ id: connection }] = await p.list()
  await assert.rejects(p.commands.connect({ credential: 'bad' }), /無效/)
  await assert.rejects(p.commands.connect({ credential: 'missing' }), /重新選擇/)
  await assert.rejects(p.commands.connect({ credential: 'c' }), /已經連線/)
  await assert.rejects(p.commands.connect({ id: connection, credential: 'b' }), /另一個/)
  assert.deepEqual(p.released, ['bad', 'c', 'b'])
  await p.commands.connect({ id: connection, credential: 'c' })
  assert.deepEqual(p.released, ['bad', 'c', 'b', 'a'])
  assert.deepEqual((await p.list()).map((c) => [c.id, c.projectId, c.credential.name]), [[connection, 'one', 'C_TOKEN']])
  await p.commands.configure({ id: connection, projectId: 'one', enabled: true })
  delete p.items.c
  await p.idle()
  await p.commands.sync({ id: connection })
  await p.idle()
  const [gone] = await p.list()
  assert.deepEqual([gone.credential, gone.status.error], [null, '請重新選擇保管庫項目。'])
  p.view = false
  await assert.rejects(p.commands.list(), /設定操作/)
})

test('one Notion account routes exact pages before catch-all, keeps receipts, and removes only the selected rule', async t => {
  const w = world(t)
  w.add(1)
  w.add(2)
  const p = installed(t, w)
  await p.commands.connect({ credential: 'c' })
  const [{ id: account }] = await p.list()
  const input = { id: account, rule: null, projectId: 'one', pageId: 'https://www.notion.so/Plan-' + id(1) + '?p=1', workflowId: 'flow', enabled: true }
  await p.commands.configure(input)
  await p.commands.configure({ id: account, rule: null, projectId: 'two', pageId: null, enabled: true })
  w.say(id(1), id(1), 1, 1, 1)
  w.say(id(2), id(2), 2, 2, 2)
  await p.idle()
  const [exact, broad] = (await p.list())[0].rules
  assert.deepEqual(p.routed.map(e => [e.resource, e.projectId, e.workflowId]).sort(), [
    [link(id(1)), 'one', 'flow'], [link(id(2)), 'two', undefined],
  ])
  assert.equal(exact.pageId, id(1))
  assert.equal(exact.status.delivered, 1)
  assert.equal(broad.status.delivered, 1)
  await assert.rejects(p.commands.configure({ ...input, pageId: dashed(id(1)) }), /已有同步規則/)
  await assert.rejects(p.commands.configure({ ...input, pageId: 'https://example.invalid/' + id(2) }), /頁面連結/)
  await assert.rejects(p.commands.configure({ ...input, rule: 'foreign' }), /重新整理/)
  await assert.rejects(p.commands.configure({ ...input, rule: undefined }), /重新整理/)
  await p.commands.configure({ id: account, rule: exact.id, enabled: false })
  w.say(id(1), id(1), 1, 3, 3)
  await p.idle()
  assert.equal(p.routed.length, 2)
  assert.deepEqual([...p.grants], ['two'])
  await p.commands.configure({ ...input, rule: exact.id })
  await p.idle()
  assert.equal(p.routed.length, 3)
  assert.equal(p.routed[2].projectId, 'one')
  await p.commands.configure({ id: account, rule: exact.id, remove: true })
  assert.deepEqual((await p.list())[0].rules.map(r => r.id), [broad.id])
  assert.deepEqual(p.released, [])
  await p.idle()
  assert.equal(p.routed.length, 3)
  await p.commands.disconnect({ id: account })
  assert.deepEqual(p.released, ['c'])
  assert.equal(p.db.prepare('SELECT COUNT(*) n FROM connection_routed').get().n, 0)
})

test('a legacy Notion connection keeps its checkpoint and refuses a replaced token from another account', async t => {
  const w = world(t)
  w.add(1)
  w.say(id(1), id(1), 1, 1, 1)
  const p = installed(t, w)
  const account = 'legacy'
  const old = { id: account, account: ME, self: [ME], name: 'Sample', workspace: '', enabled: true, projectId: 'one', credential: 'c', revision: 1 }
  p.db.prepare('INSERT INTO connections VALUES(?,?)').run(account, JSON.stringify(old))
  createStore(p.db, account).markRouted(id(1, 'c'))
  p.grants.add('one')
  const [{ rules: [migrated] }] = await p.list()
  assert.equal(migrated.id, account)
  await p.commands.configure({ id: account, rule: migrated.id, pageId: link(id(1)), enabled: true, projectId: 'one' })
  await p.idle()
  assert.equal(p.routed.length, 0)
  await assert.rejects(p.commands.configure({ id: account, projectId: 'two', enabled: true }), /重新整理/)
  p.items.c.value = 'other'
  await p.commands.sync({ id: account, rule: migrated.id })
  await p.idle()
  assert.match((await p.list())[0].rules[0].status.error, /另一個 Notion 帳號/)
})

test('same owner in identically named workspaces connects twice but a token cannot switch workspaces', async t => {
  const p = installed(t, world(t))
  p.bots = { sample: id(10), other: id(11) }
  await p.commands.connect({ credential: 'a' })
  await p.commands.connect({ credential: 'b' })
  const { connections } = await p.commands.list()
  assert.equal(connections.length, 2)
  await assert.rejects(p.commands.connect({ id: connections[0].id, credential: 'b' }), /另一個/)
  await assert.rejects(p.commands.connect({ credential: 'c' }), /已/)
})

test('ignore individual comments without retaining text or suppressing self invalidation', async t => {
  const w = world(t)
  w.add(1)
  for (let n = 1; n <= 4; n++) w.say(id(1), id(1), n === 4 ? 2 : 1, n, n, n === 4 ? ME : OTHER)
  const rows = w.comments[id(1) + '/' + id(1)]
  rows[0].rich_text = [{ plain_text: 'thank' }, { plain_text: 's' }]
  rows[1].rich_text = [{ plain_text: 'hello' }]
  w.intake.messageCategory = text => ({ thanks: '致謝', hello: '閒聊' })[text] ?? null
  const checked = []
  w.intake.ignored = input => { checked.push(input); return input.category === '致謝' }
  assert.deepEqual(await w.round(), { delivered: 2, failures: 0, pages: 1 })
  assert.deepEqual(checked, ['致謝', '閒聊', null].map(category => ({
    projectId: 'project', url: link(id(1)) + '?d=' + id(1, 'd'), category,
  })))
  assert.equal(w.routed[0].messageCategory, '閒聊')
  assert.ok(!('messageCategory' in w.routed[1]))
  assert.equal(w.dropped.length, 1)
  assert.doesNotMatch(JSON.stringify([w.routed, w.dropped]), /private words|thanks|hello/)
  delete w.intake.ignored
  assert.equal((await w.round()).delivered, 0)
})

test('auto-skip resolves the exact inbound author and page, consumes skipped comments and preserves other senders', async t => {
  const w = world(t)
  w.add(1)
  w.add(2)
  w.say(id(1), id(1), 1, 1, 1)
  const p = installed(t, w)
  await p.commands.connect({ credential: 'a' })
  const [{ id: account }] = await p.list()
  await p.commands.configure({ id: account, projectId: 'one', enabled: true })
  await p.idle()
  const { projectId, key, target } = p.routed[0]
  const source = { projectId, taskId: 'task', key, target }
  const skip = p.commands.skipRules
  const [choices, ...bad] = await skip({ op: 'options', sources: [
    source, { ...source, projectId: 'two' }, { ...source, taskId: 'other' },
    { ...source, target: target + '0' }, { ...source, key: key.slice(0, -1) + '9' },
  ] })
  assert.deepEqual(bad, [[], [], [], []])
  assert.deepEqual(choices.map(o => o.kind), ['sender', 'page', 'pageSender', 'thread'])
  assert.equal(choices[0].subject, ME + ':' + OTHER)
  assert.match(choices[2].label, /Page 1/)
  assert.doesNotMatch(JSON.stringify(await p.list()), /commentReceipts/)
  assert.doesNotMatch(p.db.prepare('SELECT data FROM connections').get().data, /private words/)
  await assert.rejects(skip({ op: 'add', source, ...choices[0], subject: ME }))
  const { id: rule } = await skip({ op: 'add', source, ...choices[2] })
  w.say(id(1), id(1), 2, 2, 2)
  w.say(id(1), id(1), 2, 3, 3, id(4, 'e'))
  w.say(id(2), id(2), 3, 4, 4)
  await p.commands.sync({ id: account })
  await p.idle()
  assert.deepEqual(p.routed.map(e => e.at).sort(), [1, 3, 4].map(n => Date.parse(iso(n))))
  await skip({ op: 'remove', id: rule })
  w.say(id(1), id(1), 2, 5, 5)
  await p.commands.sync({ id: account })
  await p.idle()
  assert.equal(p.routed.length, 4)
  assert.equal(p.routed.at(-1).at, Date.parse(iso(5)))
})

test('a host restart keeps the last status and does not read the pages again until the round is due', async t => {
  const w = world(t)
  w.add(1)
  w.say(id(1), id(1), 1, 1, 1)
  const p = installed(t, w)
  await p.commands.connect({ credential: 'a' })
  const [{ id: key }] = await p.list()
  await p.commands.configure({ id: key, projectId: 'one', workflowId: 'flow', enabled: true })
  await p.idle()
  const [{ rules: [{ status }] }] = await p.list()
  assert.ok(status.at)

  // The store outlives the process; the package closes its own handle on dispose.
  const copy = () => {
    const db = new DatabaseSync(':memory:')
    for (const { name, sql } of p.db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table'").all()) {
      db.exec(sql)
      for (const row of p.db.prepare(`SELECT * FROM "${name}"`).all()) {
        db.prepare(`INSERT INTO "${name}" VALUES(${Object.keys(row).map(() => '?')})`).run(...Object.values(row))
      }
    }
    return db
  }
  const soon = installed(t, w, copy(), p)
  assert.equal((await soon.list())[0].busy, false)
  assert.deepEqual((await soon.list())[0].rules[0].status, status)

  const db = copy(), row = JSON.parse(db.prepare('SELECT data FROM connections').get().data)
  for (const last of Object.values(row.last)) last.at -= 15 * 60_000
  db.prepare('UPDATE connections SET data=?').run(JSON.stringify(row))
  const later = installed(t, w, db, p)
  assert.equal((await later.list())[0].busy, true)
  await later.idle()
  assert.ok((await later.list())[0].rules[0].status.at >= status.at)
})
