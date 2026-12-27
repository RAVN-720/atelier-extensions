import { canvasMaterializer } from '../rust/materialize.mjs'
import Database from 'better-sqlite3'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { createCanvasReplyService, createCanvasImageStager } from '../src/canvas-agent'
import type { CanvasReplyHost, CanvasRunOptions } from '../src/host'
import type { CanvasDoc } from '../view/src/shared/contracts/canvas'

class ValidationError extends Error {}
class AccountUnavailable extends Error {}
const answer = (body: string) => ({
  reply: JSON.stringify({ body, results: [{ id: 'answer', kind: 'answered', text: body }], edits: [] }),
  sessionId: 'thread-session', usage: null
})
const canvas = (id: string) => ({ id, host_kind: 'task' as const, host_id: 'task', current_rev: 1 })

const cleanup: Array<() => void> = []
afterEach(() => { for (const callback of cleanup.splice(0).reverse()) callback() })

function fixture(overrides: Partial<CanvasReplyHost> = {}) {
  const db = new Database(':memory:')
  cleanup.push(() => db.close())
  db.exec(`
    CREATE TABLE canvases (id TEXT PRIMARY KEY, host_kind TEXT, host_id TEXT, current_rev INTEGER, title TEXT);
    CREATE TABLE canvas_threads (id TEXT PRIMARY KEY, canvas_id TEXT, number INTEGER, removed_at INTEGER);
    CREATE TABLE canvas_messages (id TEXT PRIMARY KEY, thread_id TEXT, author_kind TEXT, body TEXT, request TEXT, created_at INTEGER);
    CREATE TABLE canvas_items (id TEXT PRIMARY KEY, canvas_id TEXT, thread_id TEXT, message_id TEXT, text TEXT, state TEXT,
      created_at INTEGER, updated_at INTEGER, handled_by_agent INTEGER DEFAULT 0);
    CREATE TABLE canvas_sessions (canvas_id TEXT PRIMARY KEY, generation INTEGER, runtime TEXT, lane TEXT, model TEXT, cwd TEXT,
      instructions TEXT, session_id TEXT, status TEXT, usage_total TEXT, created_at INTEGER);
    CREATE TABLE canvas_reply_jobs (id TEXT PRIMARY KEY, canvas_id TEXT, thread_id TEXT, message_id TEXT UNIQUE, item_id TEXT,
      status TEXT, generation INTEGER, error TEXT, created_at INTEGER, responders TEXT, token_hash TEXT, started_at INTEGER, completed_at INTEGER);
    CREATE TABLE canvas_reply_results (message_id TEXT PRIMARY KEY, results TEXT);
    CREATE TABLE canvas_reply_authors (message_id TEXT PRIMARY KEY, owner_id TEXT, handle TEXT, name TEXT);
    CREATE TABLE canvas_related_requests (message_id TEXT PRIMARY KEY, canvas_id TEXT, item_id TEXT);
  `)
  const host: CanvasReplyHost = {
    replyBudget: 18_000_000,
    canvasSql: () => db,
    canvasEnabled: () => true,
    readReplySettings: () => ({ runtime: 'codex', lane: null, model: null, cwd: '/fixture', instructions: 'Review' }),
    ValidationError, AccountUnavailable,
    runCodex: async () => { throw new Error('A fixture runner is required') },
    runClaude: async () => { throw new Error('A fixture runner is required') },
    canvasRunContext: () => ({ environment: {}, onSpawn: () => {}, release: () => {} }),
    canvasAgentTools: () => ({ tools: [], feedback: new Map() }),
    canvasAppliedEdits: () => [],
    startCanvasTurnMcp: async () => ({ url: 'http://127.0.0.1:1/canvas-turn', close: async () => {} }),
    readCanvasProducerInputs: () => undefined,
    canvasReplyLocationContract: {},
    canvasReplyDecisionContract: {},
    inheritedCanvasResponders: () => [],
    canvasRow: id => db.prepare('SELECT * FROM canvases WHERE id=?').get(id) as ReturnType<CanvasReplyHost['canvasRow']>,
    canvasThread: id => db.prepare('SELECT * FROM canvas_threads WHERE id=?').get(id) as ReturnType<CanvasReplyHost['canvasThread']>,
    canvasMessage: id => db.prepare('SELECT * FROM canvas_messages WHERE id=?').get(id) as ReturnType<CanvasReplyHost['canvasMessage']>,
    canvasMessages: id => db.prepare('SELECT id,body FROM canvas_messages WHERE thread_id=?').all(id) as ReturnType<CanvasReplyHost['canvasMessages']>,
    canvasItem: id => db.prepare('SELECT id,state FROM canvas_items WHERE id=?').get(id) as ReturnType<CanvasReplyHost['canvasItem']>,
    canvasDoc: () => ({ pages: [] }),
    canvasPageVersions: () => ({}),
    canvasImage: () => null,
    readCanvasImage: async () => { throw new Error('Fixture has no image authority') },
    threadView: () => ({ anchor: { pageId: 'p', blockId: null, shape: { kind: 'page' } }, anchorRev: 1, crop: null, messages: [] }) as ReturnType<CanvasReplyHost['threadView']>,
    announceCanvas: () => {},
    touchCanvas: () => {},
    canvasHostActive: () => true,
    canvasHostKey: row => row.host_id,
    canvasDecisionsPrompt: () => null,
    parseCanvasReply: source => JSON.parse(source),
    validateCanvasRelated: () => {},
    applyCanvasEdits: () => [],
    recordCanvasDecisions: () => {},
    canvasResponders(job) {
      const parsed = JSON.parse(job.responders || '[]') as ReturnType<CanvasReplyHost['canvasResponders']>
      return parsed.length ? parsed : [{ handle: 'agent', status: 'queued' }]
    },
    findOwnerByHandle: () => null,
    getOwner: () => null,
    ownerDecision: () => ({ vendor: 'codex', model: null }),
    ...overrides
  }

  function worker() {
    const service = createCanvasReplyService(host)
    cleanup.push(service.dispose)
    return service
  }
  const first = worker()
  function enqueue(canvasId: string, messageId: string, body = '@agent 原句') {
    const threadId = `thread-${messageId}`, itemId = `item-${messageId}`
    db.prepare("INSERT OR IGNORE INTO canvases VALUES (?,'task','task',1,'Fixture')").run(canvasId)
    db.prepare("INSERT INTO canvas_threads (id,canvas_id,number) VALUES (?,?,1)").run(threadId, canvasId)
    db.prepare("INSERT INTO canvas_messages (id,thread_id,author_kind,body,created_at) VALUES (?,?,'user',?,1)").run(messageId, threadId, body)
    db.prepare("INSERT INTO canvas_items (id,canvas_id,thread_id,message_id,text,state,created_at,updated_at) VALUES (?,?,?,?,?,'open',1,1)").run(itemId, canvasId, threadId, messageId, body)
    first.queueCanvasMessage(canvasId, messageId, itemId)
    return { threadId, itemId }
  }
  const jobs = () => db.prepare('SELECT status,token_hash,generation,started_at FROM canvas_reply_jobs ORDER BY rowid').all()
  const replies = () => db.prepare("SELECT id,body FROM canvas_messages WHERE author_kind='agent' ORDER BY rowid").all()
  return { db, host, first, worker, enqueue, jobs, replies }
}

it('recovers a durable running job, revokes its proof and replies once from the original words', async () => {
  const f = fixture()
  f.enqueue('canvas', 'request')
  f.db.exec("UPDATE canvas_sessions SET session_id='old-session'; UPDATE canvas_reply_jobs SET status='running',token_hash='old-proof',started_at=22,responders='[]'")
  f.first.recoverCanvasReplies()
  expect(f.jobs()).toMatchObject([{ status: 'queued', token_hash: null, started_at: 22 }])
  const runner = vi.fn(async (options: CanvasRunOptions) => {
    expect(options).toMatchObject({ explicit: true, canvas: { mcpUrl: 'http://127.0.0.1:1/canvas-turn' }, usage: { purpose: 'canvas.reply', sourceId: 'task' } })
    expect(options.continueSessionId).toBeUndefined()
    expect(JSON.parse(options.prompt).requests).toMatchObject([{ messageId: 'request', message: '@agent 原句' }])
    return answer('收到')
  })
  await f.first.drainCanvasReplies(runner)
  await f.first.drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledOnce()
  expect(f.replies()).toEqual([{ id: 'agent:request', body: '收到' }])
  expect(f.jobs()).toMatchObject([{ status: 'done', token_hash: null, generation: 2 }])
})

it('revokes a disposed worker without canceling its recoverable job or publishing its late response', async () => {
  const f = fixture()
  f.enqueue('canvas', 'request')
  let resolveAnswer: ((result: ReturnType<typeof answer>) => void) | undefined
  let signal: AbortSignal | undefined
  const pending = f.first.drainCanvasReplies(options => new Promise(resolve => { signal = options.signal; resolveAnswer = resolve }))
  await vi.waitFor(() => expect(resolveAnswer).toBeDefined())
  f.first.dispose()
  expect(signal!.aborted).toBe(true)
  resolveAnswer!(answer('late'))
  await pending
  expect(f.replies()).toEqual([])
  expect(f.jobs()).toMatchObject([{ status: 'running' }])

  const next = f.worker()
  next.recoverCanvasReplies()
  await next.drainCanvasReplies(async () => answer('recovered'))
  expect(f.replies()).toEqual([{ id: 'agent:request', body: 'recovered' }])
})

it('runs independent canvases in parallel and never runs two turns on the same canvas', async () => {
  const f = fixture()
  f.enqueue('first', 'one')
  f.enqueue('second', 'two')
  const turns: Array<{ id: string; finish(): void }> = []
  const drain = f.first.drainCanvasReplies(options => new Promise(resolve => {
    turns.push({ id: JSON.parse(options.prompt).requests[0].messageId, finish: () => resolve(answer('done')) })
  }))
  await vi.waitFor(() => expect(turns.map(turn => turn.id)).toEqual(['one', 'two']))
  f.enqueue('second', 'three')
  expect(turns).toHaveLength(2)
  turns[1].finish()
  await vi.waitFor(() => expect(turns.at(-1)?.id).toBe('three'))
  turns[0].finish()
  turns[2].finish()
  await drain
  expect(f.replies()).toHaveLength(3)
})

it('stages only verified canvas images, deduplicates attachments and cleans staged files', async () => {
  const image = { sha256: 'a'.repeat(64), mime: 'image/png' as const, width: 1, height: 1, bytes: 3 }
  const doc: CanvasDoc = { pages: [{ id: 'page', title: 'A page', blocks: [
    { id: 'first', nature: 'source', image }, { id: 'second', nature: 'source', image }
  ] }] }
  const { host } = fixture({
    canvasImage: (canvasId, hash) => canvasId === 'allowed' && hash === image.sha256 ? image : null,
    readCanvasImage: async () => ({ sha256: image.sha256, mimeType: image.mime, dataBase64: 'YWJj', size: 'full' })
  })
  const { prepareCanvasImages } = createCanvasImageStager(host)
  await expect(prepareCanvasImages(canvas('foreign'), doc, [])).rejects.toThrow('Image does not belong to this canvas')
  const staged = await prepareCanvasImages(canvas('allowed'), doc, [])
  try {
    expect(staged.images).toHaveLength(1)
    expect(staged.references.map(reference => reference.attachment)).toEqual([1, 1])
    expect(existsSync(staged.images[0])).toBe(true)
  } finally { staged.dispose() }
  expect(existsSync(staged.images[0])).toBe(false)
})

it.each([49152, 49153, 49154, 196609])('stages %i bytes across decoder boundaries with private file permissions', async length => {
  const data = Buffer.alloc(length)
  for (let i = 0; i < length; i++) data[i] = i & 255
  const image = { sha256: 'b'.repeat(64), mime: 'image/png' as const, width: 1, height: 1, bytes: length }
  const doc: CanvasDoc = { pages: [{ id: 'page', title: 'Page', blocks: [{ id: 'block', nature: 'source', image }] }] }
  const { host } = fixture({
    canvasImage: () => image,
    readCanvasImage: async () => ({ sha256: image.sha256, mimeType: image.mime, dataBase64: data.toString('base64'), size: 'full' })
  })
  const staged = await createCanvasImageStager(host).prepareCanvasImages(canvas('allowed'), doc, [])
  try {
    expect(readFileSync(staged.images[0]).equals(data)).toBe(true)
    if (process.platform !== 'win32') expect(statSync(staged.images[0]).mode & 0o777).toBe(0o600)
  } finally { staged.dispose() }
})

it('keeps separate host limits and avoids racing the same pending turns on every wake', async () => {
  const f = fixture()
  for (const id of ['a', 'b', 'c', 'd', 'e']) f.enqueue(id, id)
  f.db.prepare("UPDATE canvases SET host_id='other' WHERE id='e'").run()
  const turns: Array<{ id: string; finish(): void }> = []
  const pending = f.first.drainCanvasReplies(options => new Promise(resolve => {
    turns.push({ id: JSON.parse(options.prompt).requests[0].messageId, finish: () => resolve(answer('done')) })
  }))
  await vi.waitFor(() => expect(turns.map(t => t.id)).toEqual(['a', 'b', 'c', 'e']))
  const races = vi.spyOn(Promise, 'race')
  try {
    for (let i = 0; i < 50; i++) { f.first.wakeCanvasReplies(); await Promise.resolve() }
    expect(turns).toHaveLength(4)
    expect(races).not.toHaveBeenCalled()
  } finally { races.mockRestore() }
  turns[0].finish()
  await vi.waitFor(() => expect(turns[4]?.id).toBe('d'))
  for (const turn of turns.slice(1)) turn.finish()
  await pending
  expect(f.replies()).toHaveLength(5)
})

it('keeps requests in order and splits a canvas after twenty messages', async () => {
  const f = fixture()
  const ids = Array.from({ length: 23 }, (_, i) => 'message-' + i)
  for (const id of ids) f.enqueue('batch', id)
  const batches: string[][] = []
  await f.first.drainCanvasReplies(async options => {
    batches.push(JSON.parse(options.prompt).requests.map((r: { messageId: string }) => r.messageId))
    return { reply: 'done', sessionId: 'fixture', usage: null }
  })
  expect(batches).toEqual([ids.slice(0, 20), ids.slice(20)])
  expect(f.replies()).toHaveLength(23)
})

it('releases active replies and accepts the next request after a transport cleanup error', async () => {
  const close = vi.fn().mockRejectedValueOnce(new Error('fixture close failed')).mockResolvedValue(undefined)
  const f = fixture({ startCanvasTurnMcp: async () => ({ url: 'http://127.0.0.1:1/canvas-turn', close }) })
  f.enqueue('canvas', 'one')
  let first: AbortSignal | undefined
  await expect(f.first.drainCanvasReplies(async options => {
    first = options.signal
    return answer('first')
  })).rejects.toThrow('fixture close failed')
  f.first.wakeCanvasReplies()
  expect(first?.aborted).toBe(false)
  f.enqueue('canvas', 'two')
  await f.first.drainCanvasReplies(async () => answer('next'))
  expect(f.replies()).toHaveLength(2)
  expect(close).toHaveBeenCalledTimes(2)
})

it('resolves only distinct addresses outside code across disposable and short message buffers', () => {
  const owner = vi.fn((_handle: string) => null)
  const f = fixture({ findOwnerByHandle: owner })
  f.enqueue('canvas', 'long', '文'.repeat(60000) + ' @Blue @blue x@red ` @hidden ` ```\n @ignored ```：@AGENT @Gray')
  expect(owner.mock.calls.map(call => call[0])).toEqual(['blue', 'gray'])
  expect(f.jobs()).toHaveLength(1)
  f.enqueue('canvas', 'short', '@other @OTHER ``` @agent')
  expect(owner).toHaveBeenCalledTimes(3)
  expect(owner).toHaveBeenLastCalledWith('other')
  f.enqueue('canvas', 'cross', '` @no ```\n @masked ``` @still-no`@yes @YES ` @ok')
  expect(owner.mock.calls.map(call => call[0])).toEqual(['blue', 'gray', 'other', 'yes', 'ok'])
  expect(f.jobs()).toHaveLength(1)
})

it('keeps normalized identities and duplicate numbering stable in producer order', async () => {
  const digest = vi.fn((_text: string) => '0123456789abcdef')
  const { doc } = await canvasMaterializer.report({
    report: {
      cases: [
        { id: 'later', group: ' G ', title: ' 標題\t 一 ', result: 'pass' },
        { id: 'first', group: 'G', title: 'Item', key: '\uFEFF first\n name ', result: 'pass' }
      ],
      producerOrder: ['first', 'later'],
      feedback: [], files: [], registered: false
    },
    digest, copyPicture: () => null
  })
  expect(digest.mock.calls.map(([value]) => value)).toEqual(['first name', 'G\0標題 一'])
  expect(doc.pages.map(page => page.id)).toEqual(['p-0123456789ab-2', 'p-0123456789ab'])
})

it('keeps simultaneous attachment staging isolated across yields and legacy line breaks', async () => {
  const image = { sha256: 'c'.repeat(64), mime: 'image/png' as const, width: 1, height: 1, bytes: 1048579 }
  const doc: CanvasDoc = { pages: [{ id: 'page', title: 'Page', blocks: [{ id: 'block', nature: 'source', image }] }] }
  await Promise.all([7, 127, 254].map(async value => {
    const data = Buffer.alloc(image.bytes, value)
    const encoded = data.toString('base64')
    const dataBase64 = value === 127 ? encoded.slice(0, 1048580) + '\n' + encoded.slice(1048580)
      : value === 254 ? ' ' + encoded.replaceAll('/', '_').replaceAll('+', '-').replace(/=+$/, '') + '=ignored'
      : encoded
    const { host } = fixture({
      canvasImage: () => image,
      readCanvasImage: async () => ({ sha256: image.sha256, mimeType: image.mime, dataBase64, size: 'full' })
    })
    const staged = await createCanvasImageStager(host).prepareCanvasImages(canvas('allowed'), doc, [])
    try { expect(readFileSync(staged.images[0]).equals(data)).toBe(true) }
    finally { staged.dispose() }
  }))
})

it('cancels stale jobs without skipping live ones during the same snapshot', async () => {
  const f = fixture()
  const old = f.enqueue('batch', 'old')
  f.enqueue('batch', 'new')
  f.db.prepare("UPDATE canvas_items SET state='closed' WHERE id=?").run(old.itemId)
  const ids: string[] = []
  await f.first.drainCanvasReplies(async options => {
    ids.push(...JSON.parse(options.prompt).requests.map((r: { messageId: string }) => r.messageId))
    return answer('done')
  })
  expect(ids).toEqual(['new'])
  expect(f.jobs()).toMatchObject([{ status: 'canceled' }, { status: 'done' }])
})

it('retries failed recipients and preserves completed replies and other threads', () => {
  const f = fixture()
  const one = f.enqueue('batch', 'one')
  f.enqueue('batch', 'two')
  const done = { handle: 'first', status: 'done' }
  f.db.prepare("UPDATE canvas_reply_jobs SET status='failed', responders=?").run(
    JSON.stringify([done, { handle: 'agent', status: 'failed', error: 'offline' }]))
  f.first.retryCanvasAgent({ threadId: one.threadId })
  expect(f.jobs()).toMatchObject([{ status: 'queued' }, { status: 'failed' }])
  const recipients = f.db.prepare('SELECT responders FROM canvas_reply_jobs WHERE thread_id=?').pluck().get(one.threadId) as string
  expect(JSON.parse(recipients)).toEqual([done, { handle: 'agent', status: 'queued' }])
})

it('keeps partial ranks, grouped cases and remaining display order separate across memory growth', async () => {
  const cases = ['unlisted', 'last', 'first', 'other'].map((id, i) => ({
    id, title: i === 2 ? 'x'.repeat(200_000) : id, result: 'pass' as const
  }))
  const { doc } = await canvasMaterializer.report({
    report: {
      cases, producerOrder: ['first', 'first', 'last'],
      pages: [{ title: 'Group', items: ['last', 'first'] }],
      feedback: [], files: [], registered: false
    },
    digest: () => '0123456789abcdef', copyPicture: () => null
  })
  expect(doc.pages[0].sections?.map(section => section.id)).toEqual(['p-0123456789ab-3', 'p-0123456789ab'])
  expect(doc.pages.slice(1).map(page => page.id)).toEqual(['p-0123456789ab-2', 'p-0123456789ab-4'])
})

it('reuses the last matching image and skips unrelated historical pages without pictures', async () => {
  const key = 'p-0123456789ab/before'
  const digest = () => '0123456789abcdef'
  const old = { id: 'before', image: { sha256: 'old' } }
  const current = { id: key, image: { sha256: 'current' } }
  const previous = { sources: { [key]: 'fixture.png' }, doc: { pages: [
    { id: 'p-0123456789ab', blocks: [old] }, { id: 'group', sections: [], blocks: [current] }
  ] } }
  const copyPicture = vi.fn()
  const report = { cases: [{ id: 'sample', title: 'Sample', before: { shot: { path: 'fixture.png' } } }] }
  const first = await canvasMaterializer.report({ report, previous, digest, copyPicture })
  expect(copyPicture).not.toHaveBeenCalled()
  expect(first.doc.pages[0].blocks[0].image).toBe(current.image)
  expect(first.sources).toEqual(previous.sources)
  const unread = { sources: {}, doc: { pages: [{ get blocks() { throw Error('unnecessary previous read') } }] } }
  const next = await canvasMaterializer.report({ previous: unread, digest, copyPicture,
    report: { cases: [{ id: 'sample', title: 'Sample', after: { text: 'text only' } }] } })
  expect(next.doc.pages[0].blocks[0].text).toBe('text only')
})

it('closes the original context and transport before a session retry', async () => {
  const phases: string[] = []
  const f = fixture({
    startCanvasTurnMcp: async () => ({ url: 'http://127.0.0.1:1/mock', close: async () => { phases.push('close') } }),
    canvasRunContext: () => ({ environment: {}, onSpawn: () => {}, release: () => { phases.push('release') } })
  })
  f.enqueue('canvas', 'retry')
  await f.first.drainCanvasReplies(async () => {
    phases.push('attempt')
    if (phases.length === 1) throw Object.assign(new Error('fixture'), { code: 'SESSION_NOT_FOUND' })
    return answer('resumed')
  })
  expect(phases).toEqual(['attempt', 'release', 'close', 'attempt', 'release', 'close'])
  expect(f.replies()).toEqual([{ id: 'agent:retry', body: 'resumed' }])
})

it('uses one message with thread validation and respects absent projected revisions', async () => {
  const canvasPageTitles = vi.fn((id: string) => id === 'gone' ? undefined : [{ id: 'page', title: 'Short' }])
  const canvasDoc = vi.fn(() => ({ pages: [] }))
  const f = fixture({ canvasPageTitles, canvasDoc, canvasMessages: () => { throw Error('Unexpected full thread') } })
  f.enqueue('canvas', 'request')
  f.db.exec("INSERT INTO canvases VALUES ('other','task','task',2,'Other'), ('gone','task','task',9,'Missing')")
  f.db.exec("UPDATE canvas_messages SET thread_id='changed' WHERE id='request'")
  const prompts: Array<Record<string, unknown>> = []
  await f.first.drainCanvasReplies(async options => { prompts.push(JSON.parse(options.prompt)); return answer('ok') })
  expect(prompts[0].requests).toEqual([{ messageId: 'request', threadId: 'thread-request', appliedEdits: [] }])
  expect(prompts[0].otherCanvases).toEqual([{ id: 'other', title: 'Other', pages: [{ id: 'page', title: 'Short' }] }, { id: 'gone', title: 'Missing' }])
  expect(canvasDoc.mock.calls).toEqual([['canvas', 1]])
  expect(canvasPageTitles.mock.calls).toEqual([['other', 2], ['gone', 9]])
})

it('keeps historical anchors on their own revision while sharing the current document', async () => {
  const canvasDoc = vi.fn(() => null)
  const f = fixture({ canvasDoc })
  const { prepareCanvasImages } = createCanvasImageStager(f.host)
  const one = f.host.threadView('one')
  const staged = await prepareCanvasImages(canvas('canvas'), { pages: [] }, [one, one, { ...one, anchorRev: 9 }])
  try { expect(canvasDoc.mock.calls).toEqual([['canvas', 9]]) }
  finally { staged.dispose() }
})

it('does not resume a retry after disposal during transport cleanup', async () => {
  const close = vi.fn(async () => { f.first.dispose() })
  const f = fixture({ startCanvasTurnMcp: async () => ({ url: 'http://127.0.0.1:1/mock', close }) })
  f.enqueue('canvas', 'request')
  const runner = vi.fn(async () => { throw Object.assign(new Error('fixture'), { code: 'SESSION_NOT_FOUND' }) })
  await f.first.drainCanvasReplies(runner)
  expect(runner).toHaveBeenCalledTimes(1)
  expect(f.jobs()).toMatchObject([{ status: 'queued', token_hash: null }])
})

it('uses the first matching page of this revision and ignores missing image anchors', async () => {
  const image = { sha256: 'b'.repeat(64), mime: 'image/png' as const, width: 1, height: 1, bytes: 3 }
  const doc: CanvasDoc = { pages: [
    { id: 'p', title: 'First', blocks: [{ id: 'a', nature: 'source', image }] },
    { id: 'p', title: 'Second', blocks: [{ id: 'b', nature: 'source', image }] }
  ] }
  const { host } = fixture({
    canvasImage: (_, hash) => hash === image.sha256 ? image : null,
    readCanvasImage: async () => ({ sha256: image.sha256, mimeType: image.mime, dataBase64: 'YWJj', size: 'full' })
  })
  const thread = host.threadView('one')
  const missing = { ...thread, anchor: { ...thread.anchor, pageId: 'elsewhere' } }
  const staged = await createCanvasImageStager(host).prepareCanvasImages(canvas('allowed'), doc, [thread, missing, thread])
  try {
    expect(staged.references.map(ref => ref.blockId)).toEqual(['a', 'b', 'a', 'a'])
    expect(staged.images).toHaveLength(1)
  } finally { staged.dispose() }
})

it('checks raw UTF-16 length before trimming and accepts the exact limit on repair', async () => {
  const f = fixture({ replyBudget: 2 })
  f.enqueue('canvas', 'size')
  const runs: string[] = []
  await f.first.drainCanvasReplies(async options => {
    runs.push(options.prompt)
    return { reply: runs.length === 1 ? ' 🚀' : '🚀', sessionId: 'local', usage: null }
  })
  expect(runs).toHaveLength(2)
  expect(JSON.parse(runs[1]).correction.validationError).toBe('回覆太長，請重試。')
  expect(f.replies()).toEqual([{ id: 'agent:size', body: '🚀' }])
})

it('projects only current-revision anchors in thread order between historical image reads', async () => {
  const image = { sha256: 'a'.repeat(64), mime: 'image/png' as const, width: 1, height: 1, bytes: 3 }
  const current: CanvasDoc = { pages: ['p', 'q'].map(id => ({ id, title: id, blocks: [{ id, nature: 'source', image }] })) }
  const previous: CanvasDoc = { pages: [{ id: 'p', title: 'old', blocks: [{ id: 'previous', nature: 'source', image }] }] }
  const canvasDoc = vi.fn(() => previous)
  const { host } = fixture({
    canvasDoc, canvasImage: () => image,
    readCanvasImage: async () => ({ sha256: image.sha256, mimeType: image.mime, dataBase64: 'YWJj', size: 'full' })
  })
  const p = host.threadView('p')
  const q = { ...p, anchor: { ...p.anchor, pageId: 'q' } }
  const old = { ...p, anchorRev: 0 }
  const staged = await createCanvasImageStager(host).prepareCanvasImages(canvas('allowed'), current, [q, old, p, old, q])
  try {
    expect(staged.references.map(ref => ref.blockId)).toEqual(['p', 'q', 'q', 'previous', 'p', 'previous', 'q'])
    expect(canvasDoc.mock.calls).toEqual([['allowed', 0], ['allowed', 0]])
  } finally { staged.dispose() }
})
