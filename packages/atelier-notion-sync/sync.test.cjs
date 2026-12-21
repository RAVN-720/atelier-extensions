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
  w.store = createStore(db)
  w.client = createNotion({ token: 'sample', fetch: w.fetch, wait: async () => {} })
  w.routed = []
  w.dropped = []
  const intake = {
    route: async (e) => (w.routed.push(e), { taskId: 'task', action: 'created' }),
    invalidate: (e) => w.dropped.push(e),
  }
  w.round = (config = {}) =>
    round({
      client: w.client, store: w.store, intake, now: (w.now += 300_000),
      config: { self: [ME, BOT], account: ME, projectId: 'project', since: start, ...config },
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

test('answered, own and earlier comments open nothing; an own reply withdraws older drafts', async (t) => {
  const w = world(t)
  w.add(1)
  w.say(id(1), id(1), 1, 1, -10)
  w.say(id(1), id(1), 2, 2, 10)
  w.say(id(1), id(1), 2, 3, 11, BOT)
  w.say(id(1), id(1), 3, 4, 12, ME)
  await w.round()
  assert.equal(w.routed.length, 0)
  assert.deepEqual(w.dropped.map((e) => e.at), [Date.parse(iso(11)), Date.parse(iso(12))])
  w.say(id(1), id(1), 2, 5, 70)
  await w.round()
  assert.deepEqual(w.routed.map((e) => e.at), [Date.parse(iso(70))])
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

test('settings: the person behind the token, a chosen project, a look back only once, and another account is refused', async (t) => {
  const w = world(t)
  w.add(1)
  t.mock.method(globalThis, 'fetch', (...args) => w.fetch(...args))
  let time = start + 3_600_000
  t.mock.method(Date, 'now', () => time)
  const commands = {}, grants = [], secrets = {}
  let dispose, view = true
  activate({
    id: 'sync',
    onDispose: (fn) => (dispose = fn),
    commands: { register: (name, fn) => (commands[name.split('.')[1]] = fn), ValidationError: Error },
    workspace: {
      fromOwnView: () => view,
      openStore: () => new DatabaseSync(':memory:'),
      secrets: { read: async (k) => secrets[k], write: async (k, v) => (secrets[k] = v) },
      intake: {
        projects: () => [{ id: 'one', name: 'One', workflows: [{ id: 'flow', name: 'Flow' }] }, { id: 'two', name: 'Two', workflows: [] }],
        authorize: (...a) => grants.push(a),
        route: async () => ({ action: 'created' }),
        invalidate() {},
      },
    },
  })
  t.after(() => dispose())
  await assert.rejects(commands.configure({ projectId: 'one', enabled: true }), /先連接/)
  await commands.connect({ token: 'sample' })
  assert.equal(secrets.token, 'sample')
  await assert.rejects(commands.configure({ projectId: 'one', workflowId: 'other', enabled: true }), /工作流程/)
  await commands.configure({ projectId: 'one', workflowId: 'flow', enabled: true })
  const first = await commands.list()
  assert.equal(first.since, time - 3 * 86_400_000)
  assert.equal(JSON.stringify(first).includes('sample'), false)
  time += 1000
  await commands.configure({ projectId: 'two', workflowId: '', enabled: true })
  assert.equal((await commands.list()).since, first.since)
  assert.deepEqual(grants, [['one', true], ['one', false], ['two', true]])
  await commands.configure({ projectId: 'two', enabled: false })
  time += 1000
  await commands.configure({ projectId: 'two', enabled: true })
  assert.equal((await commands.list()).since, time)
  const original = w.fetch
  w.fetch = async (address, init) =>
    address.endsWith('users/me') ? Response.json({ id: OTHER, type: 'person', name: 'Else' }) : original(address, init)
  await assert.rejects(commands.connect({ token: 'sample' }), /另一個/)
  view = false
  await assert.rejects(commands.list(), /設定操作/)
})
