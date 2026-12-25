'use strict'

const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { deflateSync } = require('node:zlib')
const { test } = require('node:test')
const { activate, createDesignMockService } = require('..')

class ValidationError extends Error {
  constructor(message, code) { super(message); this.code = code }
}

/** A real, tiny PNG whose pixel value makes each image's bytes distinct. */
function png(seed) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
    const crcBuffer = Buffer.alloc(4); crcBuffer.writeUInt32BE(crc(Buffer.concat([Buffer.from(type), data])) >>> 0)
    return Buffer.concat([length, Buffer.from(type), data, crcBuffer])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.from([0, seed, seed, seed, seed, seed, seed, 0, seed, seed, seed, seed, seed, seed])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}
function crc(bytes) {
  let value = ~0
  for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1)) }
  return ~value
}
const digest = value => createHash('sha256').update(value).digest('hex')

/** The host side of the contract over a private SQLite database and a temporary protected directory. */
function setup(t) {
  const db = new DatabaseSync(':memory:')
  const root = mkdtempSync(join(tmpdir(), 'atelier-design-mocks-'))
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE task_design_mocks (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, page TEXT NOT NULL, label TEXT, caption TEXT, path TEXT NOT NULL, source_path TEXT,
      sha256 TEXT NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, status TEXT NOT NULL,
      proposal_id TEXT, request_key TEXT, node_id TEXT, visit_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE task_design_proposals (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, pages TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE agent_interactions (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, task_id TEXT, status TEXT NOT NULL, response TEXT, html TEXT NOT NULL);
  `)
  const token = 'a'.repeat(64)
  const directory = taskId => join(root, digest(taskId))
  let depth = 0
  const changes = []
  const host = {
    ValidationError,
    ready: () => true,
    transaction(work) {
      const savepoint = `design_${depth}`
      db.exec(depth ? `SAVEPOINT ${savepoint}` : 'BEGIN IMMEDIATE')
      depth++
      try {
        const result = work()
        depth--
        db.exec(depth ? `RELEASE ${savepoint}` : 'COMMIT')
        return result
      } catch (error) {
        depth--
        db.exec(depth ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
        throw error
      }
    },
    mocks(query) {
      const where = [], values = []
      if (query.taskId !== undefined) { where.push('task_id = ?'); values.push(query.taskId) }
      if (query.id !== undefined) { where.push('id = ?'); values.push(query.id) }
      if (query.status !== undefined) { where.push('status = ?'); values.push(query.status) }
      if (query.proposalId !== undefined) { where.push('proposal_id IS ?'); values.push(query.proposalId) }
      if (query.page !== undefined) {
        const pages = Array.isArray(query.page) ? query.page : [query.page]
        where.push(`page IN (${pages.map(() => '?').join(',') || 'NULL'})`); values.push(...pages)
      }
      return db.prepare(`SELECT * FROM task_design_mocks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, label, id`).all(...values).map(row => ({ ...row }))
    },
    countMocks: taskId => db.prepare('SELECT count(*) AS n FROM task_design_mocks WHERE task_id = ?').get(taskId).n,
    insertMock(input) {
      mkdirSync(directory(input.taskId), { recursive: true })
      const sha256 = digest(input.bytes)
      const path = join(directory(input.taskId), `${sha256}.${input.mime.split('/')[1]}`)
      writeFileSync(path, input.bytes)
      const id = randomUUID()
      db.prepare(`INSERT INTO task_design_mocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.taskId, input.page, input.label, input.caption, path,
        input.sourcePath, sha256, input.mime, input.width, input.height, input.bytes.length, input.status, input.proposalId, input.requestKey, input.nodeId,
        input.visitId, input.now, input.now)
      return host.mocks({ id })[0]
    },
    deleteMocks(taskId, ids) {
      for (const id of ids) db.prepare('DELETE FROM task_design_mocks WHERE id = ? AND task_id = ?').run(id, taskId)
      let names
      try { names = readdirSync(directory(taskId)) } catch { return }
      const kept = new Set(host.mocks({ taskId }).map(row => row.path))
      for (const name of names) if (!kept.has(join(directory(taskId), name))) rmSync(join(directory(taskId), name), { force: true })
    },
    promoteMock: (taskId, id, now) => db.prepare("UPDATE task_design_mocks SET status = 'current', updated_at = ? WHERE id = ? AND task_id = ?").run(now, id, taskId),
    readMockFile(taskId, id) {
      const row = host.mocks({ taskId, id })[0]
      try { return row ? readFileSync(row.path) : null } catch { return null }
    },
    saveProposal: ({ id, taskId, pages, now }) => db.prepare(`INSERT INTO task_design_proposals VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET pages = excluded.pages, updated_at = excluded.updated_at`).run(id, taskId, JSON.stringify(pages), now, now),
    proposal(id) {
      const row = db.prepare('SELECT pages FROM task_design_proposals WHERE id = ?').get(id)
      try { return row ? JSON.parse(row.pages) : null } catch { return null }
    },
    interaction(id) {
      const row = db.prepare('SELECT id, status, response, task_id AS taskId FROM agent_interactions WHERE id = ?').get(id)
      return row && { ...row, response: row.response ? JSON.parse(row.response) : null }
    },
    openProposalForm(input) {
      if (input.capability.token !== token) throw new ValidationError('Invalid stage result capability', 'stage_capability')
      const key = `${input.taskId}:${input.key}`
      let row = db.prepare('SELECT id FROM agent_interactions WHERE request_key = ?').get(key)
      if (!row) {
        row = { id: randomUUID() }
        db.prepare("INSERT INTO agent_interactions VALUES (?, ?, ?, 'pending', NULL, ?)").run(row.id, key, input.taskId, input.html)
      }
      return { ...host.interaction(row.id), requestKey: key }
    },
    cancelInteraction: id => db.prepare("UPDATE agent_interactions SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(id),
    stageOwner(capability) {
      if (capability.token !== token) throw new ValidationError('Invalid stage result capability', 'stage_capability')
      return { nodeId: 'node', visitId: capability.visitId }
    },
    decodeImage(bytes) {
      if (bytes.subarray(1, 4).toString() === 'PNG') return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
      if (bytes.subarray(0, 3).toString() === 'GIF') return { mime: 'image/gif', width: 1, height: 1 }
      return null
    },
    shrinkImage: async () => null,
    changed: taskId => changes.push(taskId)
  }
  const service = createDesignMockService(host)
  /** The host settles a form and notifies the store, like interaction.answer and withdrawals do. */
  const settle = (id, status, response = null) => {
    db.prepare('UPDATE agent_interactions SET status = ?, response = ? WHERE id = ?').run(status, response && JSON.stringify(response), id)
    service.reconcile(db.prepare('SELECT task_id FROM agent_interactions WHERE id = ?').get(id).task_id)
  }
  const stage = () => ({ taskId: randomUUID(), nodeId: 'node', arrivedAt: 1, visitId: 'visit', recordId: 'record', token })
  const status = id => db.prepare('SELECT status FROM agent_interactions WHERE id = ?').get(id).status
  const html = id => db.prepare('SELECT html FROM agent_interactions WHERE id = ?').get(id).html
  return { db, host, service, settle, stage, status, html, changes }
}
const image = (label, seed, caption) => ({ label, caption, path: `/tmp/${label ?? 'single'}.png`, dataBase64: png(seed) })

test('registers the design-mocks feature', () => {
  const registered = []
  activate({ features: { register: (id, implementation) => registered.push([id, typeof implementation.createDesignMockService]) } })
  assert.deepEqual(registered, [['design-mocks', 'function']])
})

test('proposes options, keeps only the chosen one and tells the agent its path', async t => {
  const { db, service, settle, stage, html } = setup(t)
  const s = stage()
  const form = await service.proposeDesign({ ...s, key: 'design-restock', page: '補貨頁', images: [image('A', 1, '表格'), image('B', 2), image('C', 3)] })
  assert.equal(form.status, 'pending')
  const pending = service.listDesignMocks({ taskId: s.taskId })
  assert.deepEqual(pending.pages.map(page => [page.page, page.current, page.candidates.map(row => [row.label, row.caption])]), [['補貨頁', null, [['A', '表格'], ['B', null], ['C', null]]]])
  assert.match(html(form.id), /value="B"/)
  assert.match(html(form.id), /都不要，需要修改/)
  assert.equal(html(form.id).match(/data:image\/png;base64,/g).length, 3)

  settle(form.id, 'answered', { 'page:補貨頁': 'B', design_feedback: '' })
  const after = service.listDesignMocks({ taskId: s.taskId })
  assert.deepEqual([after.pages[0].current.label, after.pages[0].current.status, after.pages[0].candidates], ['B', 'current', []])
  assert.notEqual(after.revision, pending.revision)
  const files = db.prepare('SELECT path FROM task_design_mocks WHERE task_id = ?').all(s.taskId)
  assert.equal(files.length, 1)
  assert.ok(existsSync(files[0].path))

  // Same key again (a restarted stage): the answer comes back with the stored copy's path.
  const again = await service.proposeDesign({ ...s, key: 'design-restock', page: '補貨頁', images: [image('A', 1), image('B', 2), image('C', 3)] })
  assert.equal(again.status, 'answered')
  assert.deepEqual(again.outcome, [{ page: '補貨頁', decision: 'chosen', label: 'B', path: files[0].path, feedback: null }])
  assert.ok(service.designMocksPrompt(s.taskId).includes(`- 補貨頁: ${files[0].path}`))

  const full = await service.readDesignMockImage({ taskId: s.taskId, mockId: after.pages[0].current.id, size: 'full' })
  assert.deepEqual([full.mimeType, full.dataBase64], ['image/png', png(2)])
})

test('replaces the previous current version when the user approves an overturn, and deletes its file', async t => {
  const { db, service, settle, stage } = setup(t)
  const s = stage()
  const first = await service.proposeDesign({ ...s, key: 'design-list', page: '任務列表', images: [image(null, 10)] })
  settle(first.id, 'answered', { 'page:任務列表': 'approve' })
  const old = service.listDesignMocks({ taskId: s.taskId }).pages[0].current
  const oldPath = db.prepare('SELECT path FROM task_design_mocks WHERE id = ?').get(old.id).path
  const second = await service.proposeDesign({ ...s, key: 'design-list-v2', page: '任務列表', images: [image('A', 11), image('B', 12)] })
  // The approved version stays until the user picks the new one.
  const waiting = service.listDesignMocks({ taskId: s.taskId }).pages[0]
  assert.deepEqual([waiting.current.id, waiting.candidates.map(row => row.label)], [old.id, ['A', 'B']])
  settle(second.id, 'answered', { 'page:任務列表': 'A' })
  const pages = service.listDesignMocks({ taskId: s.taskId }).pages
  assert.equal(pages.length, 1)
  assert.equal(pages[0].current.label, 'A')
  assert.notEqual(pages[0].current.id, old.id)
  assert.equal(existsSync(oldPath), false)
})

test('「都不要」 drops the options and keeps the current version', async t => {
  const { service, settle, stage } = setup(t)
  const s = stage()
  const first = await service.proposeDesign({ ...s, key: 'design-a', page: '首頁', images: [image(null, 20)] })
  settle(first.id, 'answered', { 'page:首頁': 'approve' })
  const second = await service.proposeDesign({ ...s, key: 'design-b', page: '首頁', images: [image('A', 21), image('B', 22)] })
  settle(second.id, 'answered', { 'page:首頁': 'revise', design_feedback: '按鈕太小' })
  const page = service.listDesignMocks({ taskId: s.taskId }).pages[0]
  assert.deepEqual([page.current.label, page.candidates], [null, []])
  const again = await service.proposeDesign({ ...s, key: 'design-b', page: '首頁', images: [image('A', 21), image('B', 22)] })
  assert.deepEqual(again.outcome, [{ page: '首頁', decision: 'revise', label: null, path: null, feedback: '按鈕太小' }])
})

test('a withdrawn or cancelled proposal loses its options; the current version stays', async t => {
  const { db, service, settle, stage } = setup(t)
  const s = stage()
  const first = await service.proposeDesign({ ...s, key: 'design-x', page: '頁一', images: [image(null, 50)] })
  settle(first.id, 'answered', { 'page:頁一': 'approve' })
  const second = await service.proposeDesign({ ...s, key: 'design-y', page: '頁一', images: [image('A', 51), image('B', 52)] })
  settle(second.id, 'cancelled')
  assert.deepEqual(service.listDesignMocks({ taskId: s.taskId }).pages[0].candidates, [])
  // A bulk pause cancels without listeners; the next read settles it.
  const third = await service.proposeDesign({ ...s, key: 'design-z', page: '頁一', images: [image('A', 53), image('B', 54)] })
  db.prepare("UPDATE agent_interactions SET status = 'cancelled' WHERE id = ?").run(third.id)
  assert.equal(service.reconcile(s.taskId), true)
  const page = service.listDesignMocks({ taskId: s.taskId }).pages[0]
  assert.deepEqual([page.current.label, page.candidates], [null, []])
})

test('design-set records an approved image directly and design-remove drops a page', async t => {
  const { service, stage, status } = setup(t)
  const s = stage()
  const open = await service.proposeDesign({ ...s, key: 'design-proto', page: '登入頁', images: [image('A', 60), image('B', 61)] })
  service.setDesignMock({ ...s, page: '登入頁', image: { path: '/tmp/proto.png', caption: '附件原型', dataBase64: png(62) } })
  assert.equal(status(open.id), 'cancelled')
  const page = service.listDesignMocks({ taskId: s.taskId }).pages[0]
  assert.deepEqual([page.current.caption, page.candidates], ['附件原型', []])
  assert.deepEqual(service.removeDesignPage({ ...s, page: '登入頁' }), { removed: 1 })
  assert.deepEqual(service.listDesignMocks({ taskId: s.taskId }).pages, [])
  assert.equal(service.designMocksPrompt(s.taskId), null)
})

test('rejects unlabeled options, other image types and calls without the stage capability', async t => {
  const { service, stage } = setup(t)
  const s = stage()
  await assert.rejects(service.proposeDesign({ ...s, key: 'design-bad', page: '頁', images: [image(null, 70), image(null, 71)] }), /label/)
  await assert.rejects(service.proposeDesign({ ...s, key: 'design-bad', page: '頁', images: [{ label: 'A', dataBase64: Buffer.from('GIF89a').toString('base64') }] }), /PNG/)
  await assert.rejects(service.proposeDesign({ ...s, token: '0'.repeat(64), key: 'design-bad', page: '頁', images: [image(null, 72)] }), { code: 'stage_capability' })
  assert.deepEqual(service.listDesignMocks({ taskId: s.taskId }).pages, [])
})

test('refuses excessive options across pages before any decoding', async t => {
  const { host, service, stage } = setup(t)
  let calls = 0
  host.decodeImage = () => { calls++; throw new Error('unexpected decode') }
  const pages = [4, 5].map((n, page) => ({ page: String(page), images: Array.from({ length: n }, (_, i) => image(String(i), i)) }))
  await assert.rejects(service.proposeDesign({ ...stage(), key: 'design-extra', pages }), /最多 8 張圖/)
  assert.equal(calls, 0)
})

test('stores only preview bytes when the host returns a view into a large buffer', async t => {
  const { host, service } = setup(t)
  const original = Buffer.alloc(200 * 1024, 3)
  const backing = Buffer.alloc(300 * 1024, 7)
  host.ready = () => true
  host.mocks = () => [{ id: 'mock', sha256: digest(original), mime: 'image/png' }]
  host.readMockFile = () => original
  let shrinks = 0
  host.shrinkImage = async () => { shrinks++; return { mime: 'image/png', bytes: backing.subarray(0, 4) } }
  const input = { taskId: 't', mockId: 'mock', size: 'preview' }
  const initial = await service.readDesignMockImage(input)
  backing.fill(8)
  assert.deepEqual(await service.readDesignMockImage(input), initial)
  assert.equal(shrinks, 1)
})

test('bounds decoding while accepting base64 with extra whitespace', t => {
  const { service, stage, host } = setup(t)
  const input = { ...stage(), page: 'Page' }
  const dataBase64 = ' '.repeat(14 * 1024 * 1024) + png(30)
  service.setDesignMock({ ...input, image: { dataBase64 } })
  host.decodeImage = () => { throw new Error('oversized image decoded') }
  assert.throws(() => service.setDesignMock({ ...input, image: { dataBase64: 'A'.repeat(14 * 1024 * 1024) } }), /10 MB/)
})

test('shares concurrent preview work and retries oversized results', async t => {
  const { host, service } = setup(t)
  const original = Buffer.alloc(200 * 1024, 3)
  host.ready = () => true
  host.mocks = () => [{ id: 'mock', sha256: digest(original), mime: 'image/png' }]
  host.readMockFile = () => original
  let shrinks = 0
  host.shrinkImage = async () => ({ mime: 'image/png', bytes: ++shrinks === 1 ? original : original.subarray(0, 4) })
  const read = () => service.readDesignMockImage({ taskId: 't', mockId: 'mock', size: 'preview' })
  const pair = await Promise.all([read(), read()])
  assert.deepEqual(pair[0], pair[1])
  assert.equal(shrinks, 1)
  assert.deepEqual(await read(), await read())
  assert.equal(shrinks, 2)
})

test('large wrapped URL-safe images preserve their exact bytes across chunk boundaries', t => {
  const { service, stage, host } = setup(t)
  const raw = png(42)
  const original = host.decodeImage
  let count = 0
  host.decodeImage = bytes => {
    assert.deepEqual(bytes, Buffer.from(raw, 'base64'))
    count++
    return original(bytes)
  }
  const wrapped = ' '.repeat(14 * 1024 * 1024 - 1) + raw.replaceAll('/', '_').replaceAll('+', '-').replace(/=+$/, '') + '=ignored'
  service.setDesignMock({ ...stage(), page: 'Page', image: { dataBase64: wrapped } })
  assert.equal(count, 1)
})

test('concurrent previews recheck each file and keep originals available on shrink failure', async t => {
  const { host, service } = setup(t)
  const original = Buffer.alloc(240 * 1024, 5)
  let reads = 0, shrinks = 0, release
  host.ready = () => true
  host.mocks = () => [{ id: 'mock', sha256: digest(original), mime: 'image/png' }]
  host.readMockFile = () => ++reads === 4 ? Buffer.from('changed') : Buffer.from(original)
  host.shrinkImage = () => { shrinks++; return new Promise(resolve => { release = resolve }) }
  const read = () => service.readDesignMockImage({ taskId: 't', mockId: 'mock', size: 'preview' })
  const pending = [read(), read(), read()]
  await assert.rejects(read(), /內容已變更/)
  release(null)
  for (const image of await Promise.all(pending)) assert.equal(image.dataBase64, original.toString('base64'))
  assert.equal(reads, 4)
  assert.equal(shrinks, 1)
})
