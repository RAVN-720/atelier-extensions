// @vitest-environment node
// The real client store (src/client/canvas) against the real canvas handlers, through /mobile/call; and the mock the screens are tested with, against the same handlers.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { initDb, getDb } from '@atelier-host/src/main/db/index'
import { dispatch } from '@atelier-host/src/main/handlers'
import { executeMobileCall } from '@atelier-host/src/daemon/mobile-call'
import { png, publish, published, rewriteResult, writeAttachment, writeOutput, type CaseInput } from '@atelier-host/src/main/test-support/canvas-fixture'
import { createCanvasMock, type CanvasMock } from '../client/canvas/canvas-mock'
import { CanvasStore } from '../client/canvas/canvas-store'
import { pageAnchor, pageSlot, unreadReplies, type DraftTarget } from '../client/canvas/canvas-model'
import { uploadCrop } from '../client/canvas/canvas-crop'
import { CallError, type WorkspaceClient } from '../client/transport'
import type { CanvasDetail, CanvasDoc, CanvasThread } from '../shared/contracts/canvas'

vi.mock('@atelier-host/src/main/task-complexity-queue', () => ({ taskComplexityPending: () => false, settleTaskComplexity: vi.fn(), recoverTaskComplexities: () => {}, recordTaskTitlePresentation: () => {} }))
// Nothing is dispatched: every decision here ends its task.
vi.mock('@atelier-host/src/main/task-chat', async original => ({ ...await original<typeof import('@atelier-host/src/main/task-chat')>(), syncTaskChat: vi.fn() }))
vi.mock('../client/canvas/canvas-crop', () => ({ uploadCrop: vi.fn(async () => null) }))
const directory = mkdtempSync(join(tmpdir(), 'atelier-canvas-client-'))
beforeAll(() => { vi.stubEnv('ATELIER_DATA', directory); initDb() })
afterEach(() => { vi.unstubAllEnvs(); vi.stubEnv('ATELIER_DATA', directory); vi.mocked(uploadCrop).mockReset(); vi.mocked(uploadCrop).mockResolvedValue(null); lose.clear(); cut.clear() })
afterAll(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })

/** Paths whose answer is lost after the host did its work; paths that never reach the host. */
const lose = new Set<string>(), cut = new Set<string>()
/** What a phone's transport makes of the answer. */
async function call<T = unknown>(path: string, input: unknown): Promise<T> {
  if (cut.has(path)) throw new CallError('連線逾時，稍後會重新連線。', false)
  let reply: { ok: boolean; result?: T; error?: string; code?: string }
  try {
    reply = await executeMobileCall({ path, input: JSON.parse(JSON.stringify(input)), requestId: crypto.randomUUID() }, true, { dispatch, scheduleTaskComplexity: () => {} } as never) as typeof reply
  } catch (error) { throw new CallError((error as Error).message, true, (error as { code?: string }).code) }
  if (reply.ok === false) throw new CallError(reply.error ?? '', true, reply.code)
  if (lose.has(path)) throw new CallError('連線逾時。操作可能已送達，請重新整理確認。', false)
  return (reply.result ?? reply) as T
}
const client = { connection: { url: 'test://daemon' }, call, watch: async () => {} } as unknown as WorkspaceClient
const CASES: CaseInput[] = [{ title: 'A', after: { text: 'a' } }, { title: 'B', after: { text: 'b' } }]
async function opened(cases = CASES) {
  const seeded = await published(cases)
  const store = new CanvasStore(client, seeded.taskId), id = seeded.canvasId
  store.open(id)
  expect(await store.reread()).toBeNull()
  const detail = () => store.get().details[id]
  const say = (pageId: string, text: string, target: DraftTarget = { kind: 'new', anchor: pageAnchor(pageId), anchorRev: detail().canvas.rev, image: null }) => { store.type(id, pageSlot(pageId), target, text); return store.settle(id, pageSlot(pageId)) }
  /** Everything answered and read back. */
  const settled = async () => { await store.idleQueue(); await store.reread(); await store.idleQueue(); await store.reread() }
  const page = (at = 0) => seeded.doc.pages[at].id
  const decide = (revisions = store.revisions(seeded.visitId)) => call<{ ok: boolean; error?: string; canvasChanged?: never[] }>('task.completeStage', { taskId: seeded.taskId, visitId: seeded.visitId, condition: 'approve', feedback: '', canvasRevisions: revisions })
  return { ...seeded, id, store, detail, say, settled, page, decide }
}
const bodies = (detail: CanvasDetail) => detail.threads.map(thread => thread.messages.map(message => message.body))
const states = (detail: CanvasDetail) => detail.threads.flatMap(thread => thread.items.map(item => item.state))

describe('the store on the daemon', () => {
  it('saves the local draft against the current decision after remote deletion, restoration and another edit', async () => {
    const s = await opened()
    s.say(s.page(), 'User quote'); await s.settled()
    const messageId = s.detail().threads[0].messages[0].id
    getDb().$client.prepare(`INSERT INTO canvas_decisions (id, task_id, canvas_id, scope, text, quote, message_id, created_at)
      VALUES (?,?,?,'task','Original','User quote',?,1)`).run('draft-source', s.taskId, s.id, messageId)
    getDb().$client.prepare('UPDATE canvases SET version = version + 1 WHERE id = ?').run(s.id)
    await s.store.reread()
    const original = s.detail().decisions![0]
    s.store.saveDecisionDraft(original.id, 'Local draft', original)
    await call('canvas.updateDecision', { id: original.id, remove: true })
    await call('canvas.updateDecision', { id: original.id, text: 'Restored remotely', restore: true })
    let snapshot = await call<CanvasDetail>('canvas.get', { canvasId: s.id })
    const restored = snapshot.decisions!.find(entry => !entry.supersededBy)!
    await call('canvas.updateDecision', { id: restored.id, text: 'Updated again' })
    await s.store.reread()
    const [edit] = s.store.decisionEdits(s.detail())
    expect(edit).toMatchObject({ id: original.id, text: 'Local draft', current: { text: 'Updated again' } })
    const submit = vi.fn(async () => { await s.decide(); return '' })
    await s.store.press(s.visitId, submit); expect(submit).not.toHaveBeenCalled()
    await call('canvas.updateDecision', { id: edit.current!.id, text: edit.text })
    await s.store.reread()
    snapshot = s.detail()
    expect(snapshot.decisions!.filter(entry => !entry.supersededBy)).toMatchObject([{ text: 'Local draft', quote: 'User quote' }])
    s.store.saveDecisionDraft(original.id, null)
    await s.store.press(s.visitId, submit); expect(submit).toHaveBeenCalledOnce()
  })

  it('comments, replies, edits, drops, restores, removes and decides', async () => {
    const s = await opened()
    s.say(s.page(), 'one'); s.say(s.page(1), 'two'); await s.settled()
    expect(bodies(s.detail())).toEqual([['one'], ['two']])
    const [first, second] = s.detail().threads
    s.say(s.page(), 'one', { kind: 'reply', threadId: first.id }); await s.settled()
    const duplicate = s.detail().threads[0]
    expect(duplicate.items.map(item => item.messageId)).toEqual(duplicate.messages.map(message => message.id))
    s.say(s.page(), 'more, reworded', { kind: 'edit', threadId: first.id, messageId: duplicate.messages[1].id, expected: 'one' }); await s.settled()
    expect(bodies(s.detail())[0]).toEqual(['one', 'more, reworded'])
    s.store.write(s.id, { kind: 'drop', threadId: first.id, itemId: first.items[0].id }); s.store.write(s.id, { kind: 'restore', threadId: first.id, itemId: first.items[0].id })
    s.store.write(s.id, { kind: 'remove', threadId: second.id }); await s.settled()
    expect(s.store.unsent()).toEqual([])
    expect(s.detail().threads[0].items.map(item => item.text)).toEqual(['one', 'more, reworded'])
    expect(states(s.detail())).toEqual(['open', 'open'])
    expect(await s.decide()).toMatchObject({ ok: true })
    await s.store.reread()
    expect(states(s.detail())).toEqual(['sent', 'sent'])
  })

  it('an answer that was lost: the same comment, words changed since as an edit, someone else’s newer words kept', async () => {
    const s = await opened()
    lose.add('canvas.comment'); s.say(s.page(), 'first'); await s.store.idleQueue()
    expect(s.store.unsent()).toHaveLength(1)
    lose.clear(); await s.settled()
    expect(s.store.unsent()).toEqual([])
    expect(bodies(s.detail())).toEqual([['first']])
    // Reworded here before the read: the daemon still has the older words.
    lose.add('canvas.comment'); cut.add('canvas.list'); s.say(s.page(1), 'older'); await s.store.idleQueue()
    const op = s.store.unsent()[0].op!
    lose.clear()
    s.store.write(s.id, { kind: 'edit', threadId: op.threadId, messageId: (op as { messageId: string }).messageId, body: 'newer', expected: 'older' })
    await s.store.idleQueue()
    cut.clear(); await s.settled()
    expect(bodies(s.detail())).toEqual([['first'], ['newer']])
    expect(s.store.unsent()).toEqual([])
    // Arrived, then reworded elsewhere: nothing newer was typed here.
    lose.add('canvas.comment'); cut.add('canvas.list'); s.say(s.page(), 'third'); await s.store.idleQueue()
    const third = s.store.unsent()[0].op as { messageId: string }
    lose.clear(); cut.clear()
    await call('canvas.editMessage', { messageId: third.messageId, body: 'third, on the phone' }); await s.settled()
    expect(s.store.unsent()).toEqual([])
    expect(bodies(s.detail())[2]).toEqual(['third, on the phone'])
  })

  it('taking a comment back while it is on its way leaves nothing behind', async () => {
    const s = await opened()
    lose.add('canvas.comment')
    s.say(s.page(), 'never mind')
    s.store.write(s.id, { kind: 'remove', threadId: s.detail().threads[0].id })
    lose.clear(); await s.settled()
    expect(s.store.unsent()).toEqual([])
    expect((await call<CanvasDetail>('canvas.get', { canvasId: s.id })).threads).toEqual([])
  })

  it('a page that left: the comment is drawn on the revision it was written on, a place that never was moves to one that is', async () => {
    const s = await opened()
    s.store.type(s.id, pageSlot(s.page(1)), { kind: 'new', anchor: pageAnchor(s.page(1)), anchorRev: 1, image: null }, 'on the page that leaves')
    rewriteResult(s.previewRecordId, [CASES[0]]); await publish(s.taskId); await s.store.reread()
    s.store.settle(s.id, pageSlot(s.page(1))); await s.settled()
    expect(s.detail().threads[0]).toMatchObject({ anchor: { pageId: s.page(1) }, anchorRev: 1 })
    s.say('p-never', 'nowhere', { kind: 'new', anchor: pageAnchor('p-never'), anchorRev: 1, image: null }); await s.settled()
    expect(s.detail().threads[1]).toMatchObject({ anchor: { pageId: s.page() }, anchorRev: 2, messages: [{ body: 'nowhere' }] })
    expect(s.store.unsent()).toEqual([])
  })

  it('a crop the host no longer has is uploaded again, and one that cannot be made leaves the words', async () => {
    const s = await opened()
    vi.mocked(uploadCrop).mockResolvedValueOnce(join(directory, 'nowhere.png')); s.say(s.page(), 'with a crop'); await s.settled()
    expect(s.store.unsent()).toMatchObject([{ error: '附件不在允許的位置。' }])
    vi.mocked(uploadCrop).mockResolvedValueOnce(writeAttachment('crop.png', png(90))); s.store.retry(s.id, s.store.unsent()[0].key); await s.settled()
    expect(s.detail().threads[0].crop).toMatchObject({ mime: 'image/png' })
  })
})

// ---- the mock and the daemon answer alike --------------------------------------

type Side = { call: (path: string, input: unknown) => Promise<unknown>; complete: (revisions: Record<string, number>, items?: string[]) => Promise<unknown>; republish: (cases: string[]) => Promise<void>; set: (itemId: string, state: string, visit: string | null) => Promise<void>; off: (on: boolean) => void; crops: { good: string; text: string; outside: string } }
/** Ids, times, hashes and the wording of publish-specific titles differ; everything a screen decides on does not. */
function normal(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normal)
  if (!value || typeof value !== 'object') return value
  // The clocks differ too: a thread mark compares by the replies it leaves unread.
  if ('seenAt' in value && 'messages' in value) value = { ...value, seenAt: unreadReplies(value as CanvasThread) }
  return Object.fromEntries(Object.entries(value as object).filter(([key]) => !['createdAt', 'updatedAt', 'editedAt', 'revision', 'version', 'canvasId', 'sha256', 'resultRecordId', 'dataBase64', 'bytes', 'width', 'height'].includes(key)).map(([key, entry]) => [key, normal(entry)]))
}
async function outcome(work: Promise<unknown>): Promise<unknown> {
  try { return { ok: normal(await work) } } catch (error) { const { message, code, definitive } = error as CallError; return { refused: message, code: code ?? null, definitive } }
}
const pages = (texts: string[]): CaseInput[] => texts.map((text, index) => ({ title: 'ABC'[index], after: { text, ...(index === 0 ? { screenshot: writeOutput('parity.png', png(70)) } : {}) } }))
async function daemon(): Promise<Side & { id: string; taskId: string; pageIds: string[]; sha: string; doc: CanvasDoc; agent: CanvasDetail['agent']; decisions: CanvasDetail['decisions'] }> {
  const seeded = await published(pages(['a', 'b']))
  const { agent, decisions } = await call<CanvasDetail>('canvas.get', { canvasId: seeded.canvasId })
  return { agent, decisions, id: seeded.canvasId, taskId: seeded.taskId, pageIds: seeded.doc.pages.map(page => page.id), sha: seeded.doc.pages[0].blocks[0].image!.sha256, doc: seeded.doc, call,
    complete: (revisions, items) => call('task.completeStage', { taskId: seeded.taskId, visitId: seeded.visitId, condition: 'approve', feedback: '', canvasRevisions: revisions, ...(items ? { canvasItems: items } : {}) }),
    republish: async texts => { rewriteResult(seeded.previewRecordId, pages(texts)); await publish(seeded.taskId) },
    set: async (itemId, state, visit) => { getDb().$client.prepare('UPDATE canvas_items SET state = ?, sent_visit_id = ? WHERE id = ?').run(state, visit, itemId); getDb().$client.prepare('UPDATE canvases SET version = version + 1 WHERE id = ?').run(seeded.canvasId) },
    off: on => { vi.stubEnv('ATELIER_REVIEW_CANVAS', on ? 'off' : 'on') },
    crops: { good: writeAttachment('good.png', png(71)), text: writeAttachment('words.png', 'words'), outside: join(directory, 'elsewhere.png') } }
}
function mocked(real: Awaited<ReturnType<typeof daemon>>): Side & { mock: CanvasMock } {
  const image = real.doc.pages[0].blocks[0].image!
  const crop = { ...image, sha256: 'c'.repeat(64) }
  const mock = createCanvasMock({ taskId: real.taskId, image: async () => ({ mimeType: 'image/png', dataBase64: 'AAAA' }), crop: path => path === '/store/good' ? crop : path === '/store/text' ? null : undefined,
    canvases: [{ agent: structuredClone(real.agent), decisions: structuredClone(real.decisions), id: real.id, key: 'test-report', title: '測試結果', producer: { nodeId: `${real.taskId}-preview`, name: 'Preview check' }, decisionVisitId: `${real.taskId}-gate-visit`, docs: [structuredClone(real.doc)], revisions: [{ rev: 1, visitId: `${real.taskId}-gate-visit`, recordId: `${real.taskId}-preview-record`, createdAt: 1 }], threads: [], seen: {} }] })
  return { mock, call: async (path, input) => mock.call(path, input), complete: async (revisions, items) => {
    const result = mock.complete(mock.canvases[0].decisionVisitId!, revisions, items)
    // This fixture's approved gate ends the task; canvas.complete itself does not know workflow exits.
    if (result.ok) for (const canvas of mock.canvases) if (canvas.agent) canvas.agent = { enabled: false, reason: '任務已結束；重新開啟後才能請代理回覆。' }
    return result
  },
    republish: async texts => mock.publish(real.id, doc => ({ ...doc, pages: texts.map((text, index) => {
      const page = doc.pages[index] ?? { id: '', title: '', blocks: [] }
      return { ...page, blocks: page.blocks.map(block => ({ ...block, text })) }
    }) })),
    set: async (itemId, state, visit) => { const item = mock.canvases[0].threads.flatMap(thread => thread.items).find(entry => entry.id === itemId)!; item.state = state as never; item.sentVisitId = visit; item.updatedAt++ },
    off: on => { mock.off = on }, crops: { good: '/store/good', text: '/store/text', outside: '/elsewhere' } }
}

it('carries what no visit owns, refuses it while a publish is pending, and refuses a list that is not the one shown', async () => {
  const real = await daemon(), fake = mocked(real)
  for (const side of [real, fake]) await side.call('canvas.comment', { id: 'u1', messageId: 'um1', itemId: 'ui1', canvasId: real.id, anchor: pageAnchor(real.pageIds[0]), anchorRev: 1, body: 'x', cropPath: null })
  getDb().$client.prepare('UPDATE canvases SET visit_id = NULL WHERE id = ?').run(real.id)
  fake.mock.canvases[0].decisionVisitId = null
  const complete = (revisions: Record<string, number>, items?: string[]) => [outcome(real.complete(revisions, items)), outcome(Promise.resolve().then(() => fake.mock.complete(`${real.taskId}-gate-visit`, revisions, items)))]
  void publish(real.taskId); fake.mock.publishing = true
  const [a, b] = await Promise.all(complete({ [real.id]: 1 }))
  expect(b).toEqual(a)
  expect(a).toMatchObject({ refused: '畫布正在更新，請稍等一下再送出。' })
  await publish(real.taskId); fake.mock.publishing = false
  getDb().$client.prepare('UPDATE canvases SET visit_id = NULL WHERE id = ?').run(real.id)
  const [c, d] = await Promise.all(complete({ [real.id]: 4 }))
  expect(d).toEqual(c)
  expect(c).toMatchObject({ ok: { ok: false } })
  for (const look of [[{}, []], [{ [real.id]: 1 }, []]] as Array<[Record<string, number>, string[]]>) {
    const [left, right] = await Promise.all(complete(...look))
    expect(right).toEqual(left)
    expect(left).toMatchObject({ ok: { ok: false, canvasItemsChanged: true } })
  }
  const [e, f] = await Promise.all(complete({ [real.id]: 1 }, ['ui1']))
  expect(f).toEqual(e)
  expect(e).toMatchObject({ ok: { ok: true } })
})
