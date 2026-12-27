import { waitFor } from '@testing-library/react'
import { indexedDB, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rectanglePoints, type ScreenComment } from '../screens/screen-comments'
import { canvasHost, groupedDoc, picture, repaint, sourceCanvas, reviewCanvas, reviewDoc, secondRound, thread, type CanvasHost } from '../test-fixtures/review-canvas'
import { CallError } from '../transport'
import { uploadCrop } from './canvas-crop'
import { closeLocalForTests, readLocal } from './canvas-db'
import { regroup } from './canvas-mock'
import { editable, itemCounts, openItems, withdrawn, pageAnchor, pageSlot, pageThreads, projectDetail, reopenSlot, roundItems, roundOf, roundWaits, unreadReplies, writeOf, type CanvasDraft, type CanvasOp, type DraftTarget } from './canvas-model'
import { loadCanvasImage, resetCanvasImagesForTests } from './canvas-images'
import { placeOf } from './canvas-place'
import { canvasStore, CanvasStore, resetCanvasStoresForTests } from './canvas-store'

vi.mock('./canvas-crop', () => ({ uploadCrop: vi.fn(async () => '/store/crop.png') }))
beforeEach(() => { vi.stubGlobal('indexedDB', indexedDB); vi.stubGlobal('IDBKeyRange', IDBKeyRange) })
afterEach(async () => { vi.useRealTimers(); resetCanvasStoresForTests(); resetCanvasImagesForTests(); await closeLocalForTests(); vi.unstubAllGlobals(); vi.mocked(uploadCrop).mockReset(); vi.mocked(uploadCrop).mockResolvedValue('/store/crop.png') })

const onPage = (pageId: string): DraftTarget => ({ kind: 'new', anchor: pageAnchor(pageId), anchorRev: 1, image: null })
const OFFLINE = new CallError('連線逾時，稍後會重新連線。', false)
async function opened(host: CanvasHost = canvasHost()) {
  const store = canvasStore(host.client, 'task')
  store.open('c1')
  await store.localReady(); await store.reread()
  const detail = () => store.get().details.c1
  return { ...host, store, detail,
    say: (pageId: string, text: string, target: DraftTarget = onPage(pageId)) => { store.type('c1', pageSlot(pageId), target, text); return store.settle('c1', pageSlot(pageId)) },
    settled: async () => { await store.idleQueue(); await store.reread(); await store.idleQueue(); await store.reread() },
    ops: () => store.get().ops.c1 ?? [], words: () => store.unsent().map(word => word.text), bodies: () => detail().threads.map(entry => entry.messages.map(message => message.body)) }
}
const withThread = (body = '太擠', over: Parameters<typeof reviewCanvas>[0] = {}) => canvasHost([reviewCanvas({ threads: [thread(1, 'p-1', body)], ...over })])
/** The window closes and opens again: only what this device stored is left. */
async function reload(host: CanvasHost) { await new Promise(resolve => setTimeout(resolve, 30)); resetCanvasStoresForTests(); await closeLocalForTests(); return opened(host) }
/** An answer that comes, or fails to, when the test says so. */
function gate() {
  let release!: () => void, fail!: (error: Error) => void
  const promise = new Promise<void>((resolve, reject) => { release = resolve; fail = reject })
  promise.catch(() => {})
  return { promise, release, fail }
}
const reply = (threadId: string): DraftTarget => ({ kind: 'reply', threadId })
const edit = (threadId: string, messageId: string, expected: string): DraftTarget => ({ kind: 'edit', threadId, messageId, expected })

describe('proposal selections and hosts', () => {
  const proposalCanvas = () => ({ ...reviewCanvas(), docs: [{ ...reviewDoc(), proposals: [{ id: 'direction', title: 'Weekend project', options: [{ id: 'class', label: 'Workshop' }, { id: 'guide', label: 'Guide' }] }] }] })
  it.each(['chat', 'owner'] as const)('keeps %s canvases separate from a task with the same id', async kind => {
    const canvas = { ...proposalCanvas(), host: { kind, id: 'task' } }, host = canvasHost([canvas])
    const store = canvasStore(host.client, canvas.host)
    await store.reread()
    expect(store.get().list?.canvases.map(canvas => canvas.id)).toEqual(['c1'])
    expect(canvasStore(host.client, 'task')).not.toBe(store)
    expect(host.calls('canvas.list')).toEqual([{ host: canvas.host }])
  })
  it('blocks unsent words and stale views without sending a choice', async () => {
    const s = await opened(canvasHost([proposalCanvas()])), shown = s.detail()
    s.store.type('c1', pageSlot('p-1'), onPage('p-1'), 'Keep my draft')
    expect(s.store.choose(shown, 'direction', ['class'])).not.toBe('')
    expect(s.calls('canvas.choose')).toHaveLength(0)
    expect(s.words()).toEqual(['Keep my draft'])
    s.store.clearDraft('c1', pageSlot('p-1'))
    s.mock.publish('c1', doc => doc); await s.store.reread()
    expect(s.store.choose(shown, 'direction', ['class'])).not.toBe('')
    expect(s.calls('canvas.choose')).toHaveLength(0)
  })
  it('restores an interrupted choice without sending it until explicitly retried', async () => {
    const s = await opened(canvasHost([proposalCanvas()]))
    s.fail.set('canvas.choose', OFFLINE)
    expect(s.store.choose(s.detail(), 'direction', ['guide'])).toBe('')
    await s.store.idleQueue()
    const sent = s.calls('canvas.choose')[0] as { id: string }
    s.fail.delete('canvas.choose')
    const again = await reload(s)
    expect(again.words()).toEqual(['Guide'])
    expect(s.calls('canvas.choose')).toHaveLength(1)
    again.store.retry('c1', sent.id); await again.settled()
    expect(s.calls('canvas.choose')).toEqual([sent, sent])
    expect(again.detail().selections?.[0].labels).toEqual(['Guide'])
  })
  it.each(['revision', 'items', 'edited words'] as const)('preserves a refused selection snapshot when unseen %s arrive', async change => {
    const canvas = proposalCanvas(); canvas.threads = [thread(1, 'p-1', 'Original condition')]
    const s = await opened(canvasHost([canvas])), shown = s.detail()
    if (change === 'revision') s.mock.publish('c1', doc => doc)
    else if (change === 'edited words') s.mock.call('canvas.editMessage', { messageId: shown.threads[0].messages[0].id, body: 'Changed condition', expectedBody: 'Original condition' })
    else s.mock.call('canvas.comment', { id: 'new-thread', messageId: 'new-message', itemId: 'new-item', canvasId: 'c1', anchor: pageAnchor('p-1'), anchorRev: 1, body: 'Another condition', cropPath: null })
    expect(s.store.choose(shown, 'direction', ['class'])).toBe('')
    await s.store.idleQueue()
    const sent = s.calls('canvas.choose')[0] as { id: string }
    expect(s.words()).toEqual(['Workshop'])
    expect(s.ops()[0].state).toBe('failed')
    await s.store.reread()
    s.store.retry('c1', sent.id); await s.store.idleQueue()
    expect(s.calls('canvas.choose')).toEqual([sent, sent])
    expect(s.words()).toEqual(['Workshop'])
    expect(s.detail().selections).toEqual([])
  })
  it('keeps the seen revision and items on retry after an accepted choice loses its response', async () => {
    const canvas = proposalCanvas(); canvas.threads = [thread(1, 'p-1', 'Keep this condition')]
    const s = await opened(canvasHost([canvas])), shown = s.detail()
    s.after.set('canvas.choose', () => { throw OFFLINE })
    expect(s.store.choose(shown, 'direction', ['class'])).toBe('')
    await s.store.idleQueue()
    const sent = s.calls('canvas.choose')[0] as { id: string; canvasRevisions: Record<string, number>; canvasItems: string[] }
    expect(sent.canvasRevisions).toEqual({ c1: shown.canvas.rev })
    expect(sent.canvasItems).toEqual(shown.threads.flatMap(thread => thread.items.map(item => item.id)))
    s.after.delete('canvas.choose')
    s.store.retry('c1', sent.id); await s.settled()
    expect(s.detail().selections).toHaveLength(1)
    expect(s.detail().selections?.[0].labels).toEqual(['Workshop'])
    expect(s.words()).toEqual([])
    for (const call of s.calls('canvas.choose')) expect(call).toEqual(sent)
  })
})

describe('reads', () => {

  it('keeps unchanged pages and threads by identity when another thread changes', async () => {
    const { store, mock, detail } = await opened(withThread())
    const before = detail()
    mock.call('canvas.reply', { id: 'x', itemId: null, threadId: 't1', body: '補充' })
    await store.reread()
    expect(detail()).not.toBe(before)
    expect(detail().doc).toBe(before.doc)
    expect(detail().threads[0].messages[0]).toBe(before.threads[0].messages[0])
  })

  it('keeps everything while the daemon cannot be reached, and says how often it failed', async () => {
    const s = await opened(withThread())
    s.store.type('c1', pageSlot('p-1'), onPage('p-1'), '打到一半')
    const before = s.detail()
    s.fail.set('canvas.list', OFFLINE)
    expect(await s.store.reread()).toBe(OFFLINE); await s.store.reread()
    expect(s.detail()).toBe(before)
    expect(s.store.get()).toMatchObject({ failures: 2, host: 'on' })
    expect(s.words()).toEqual(['打到一半'])
  })

  it('a canvas that cannot be read is an incomplete read with its error, cleared by the next good one', async () => {
    const s = await opened(withThread())
    s.mock.call('canvas.reply', { id: 'x', itemId: null, threadId: 't1', body: '補充' })
    s.fail.set('canvas.get', new CallError('這個畫布的內容讀不出來。', true, 'canvas_unreadable'))
    expect(await s.store.reread()).toBeInstanceOf(Error)
    expect(s.store.get().detailErrors).toEqual({ c1: '這個畫布的內容讀不出來。' })
    expect(s.store.upToDate('c1')).toBe(false)
    s.fail.clear(); await s.store.reread()
    expect(s.store.get()).toMatchObject({ detailErrors: {}, failures: 0 })
    expect(s.store.upToDate('c1')).toBe(true)
  })

  it.each([
    ['a host without the procedure', new CallError('主機版本尚未支援這項操作。請更新主機後重試，內容已保留。', true), 'off'],
    ['canvases switched off mid-way', new CallError('畫布已關閉。', true, 'canvas_off'), 'off'],
    ['no answer', OFFLINE, 'unknown'],
    ['a refusal for another reason', new CallError('請求過於頻繁，請稍後重試。', true, 'rate_limited'), 'unknown']
  ])('%s', async (_, error, state) => {
    const host = canvasHost()
    host.fail.set('canvas.list', error)
    const store = canvasStore(host.client, 'task')
    expect(await store.reread()).toBe(state === 'off' ? null : error)
    expect(store.get().host).toBe(state)
    expect(store.carried('visit')).toEqual([])
  })

  it('tasks visited long ago make room, unless they hold unsent words or are on screen', async () => {
    const host = canvasHost(), kept = canvasStore(host.client, 'with words'), watched = canvasStore(host.client, 'on screen'), idle = canvasStore(host.client, 'idle')
    kept.type('c1', pageSlot('p-1'), onPage('p-1'), '打到一半')
    watched.subscribe(() => {})
    for (let count = 0; count < 30; count++) canvasStore(host.client, `task-${count}`)
    expect(canvasStore(host.client, 'with words')).toBe(kept)
    expect(canvasStore(host.client, 'on screen')).toBe(watched)
    expect(canvasStore(host.client, 'idle')).not.toBe(idle)
  })
})

describe('writes', () => {
  it.each(['failed request', 'lost response', 'unconfirmed read'] as const)('confirms a durable source restore across reload: %s', async failure => {
    const fixture = sourceCanvas(), originalThreads = structuredClone(fixture.threads), originalDecisions = structuredClone(fixture.decisions)
    const host = canvasHost([fixture]), s = await opened(host)
    if (failure === 'failed request') host.fail.set('canvas.restoreEdit', OFFLINE)
    else host.after.set('canvas.restoreEdit', () => { host.fail.set('canvas.list', OFFLINE); if (failure === 'lost response') throw OFFLINE })
    s.store.restoreEdit('c1', 'edit-1', 2)
    s.store.restoreEdit('c1', 'edit-1', 2)
    await s.store.idleQueue()
    expect(host.calls('canvas.restoreEdit')).toHaveLength(1)
    expect(s.words()).toHaveLength(1)
    const submit = vi.fn(async () => '')
    await s.store.press('visit', submit); expect(submit).not.toHaveBeenCalled()
    const next = await reload(host)
    expect(next.words()).toHaveLength(1)
    host.fail.clear(); host.after.clear()
    next.store.retry('c1', next.ops()[0].key); await next.settled()
    expect(next.words()).toEqual([])
    expect(next.detail().doc.pages[0]).toEqual(fixture.edits![0].before)
    expect(next.detail().threads).toEqual(originalThreads)
    expect(next.detail().decisions).toEqual(originalDecisions)
    expect(fixture.docs).toHaveLength(3)
    expect(new Set(host.calls('canvas.restoreEdit').map(input => (input as { id: string }).id)).size).toBe(1)
    await next.store.press('visit', submit); expect(submit).toHaveBeenCalledOnce()
  })

  it('does not silently rebase a stale restore or turn it into a comment', async () => {
    const host = canvasHost([sourceCanvas()]), s = await opened(host)
    host.mock.publish('c1', doc => ({ ...doc, pages: doc.pages.map(page => ({ ...page, title: 'Newer title' })) }))
    s.store.restoreEdit('c1', 'edit-1', 2); await s.settled()
    expect(s.ops()[0]).toMatchObject({ kind: 'restoreEdit', expectedVersion: 2, state: 'failed', refused: true })
    s.store.retry('c1', s.ops()[0].key); await s.settled()
    expect(s.detail().doc.pages[0].title).toBe('Newer title')
    expect(host.calls('canvas.comment')).toEqual([])
    expect(host.calls('canvas.restoreEdit')).toEqual(expect.arrayContaining([expect.objectContaining({ expectedVersion: 2 })]))
    s.store.discard('c1', s.ops()[0].key)
    expect(s.words()).toEqual([])
  })

  it.each(['failed request', 'lost response', 'unconfirmed read'] as const)('keeps an outcome across reload until its result is read: %s', async failure => {
    const original = thread(1, 'p-1', 'Question')
    original.messages.push({ id: 'answer', threadId: 't1', author: { kind: 'agent' }, body: 'Choose a position', createdAt: 2, editedAt: null,
      results: [{ id: 'position', kind: 'ask', text: 'Position', options: ['Above', 'Below'] }] })
    const host = withThread('Question', { agent: { enabled: true }, threads: [original] })
    const s = await opened(host)
    if (failure === 'failed request') host.fail.set('canvas.resolveOutcome', OFFLINE)
    else host.after.set('canvas.resolveOutcome', () => { host.fail.set('canvas.list', OFFLINE); if (failure === 'lost response') throw OFFLINE })
    s.store.chooseOutcome('answer', 'position', 'Above'); await s.store.idleQueue()
    expect(s.words()).toEqual(['Above'])
    const submit = vi.fn(async () => '')
    await s.store.press('visit', submit)
    expect(submit).not.toHaveBeenCalled()
    const next = await reload(host)
    expect(next.words()).toEqual(['Above'])
    host.fail.clear(); host.after.clear()
    next.store.retry('c1', next.ops()[0].key); await next.settled()
    expect(next.words()).toEqual([])
    expect(next.detail().threads[0].messages.find(message => message.id === 'answer')?.results?.[0].resolution).toBe('Above')
    await next.store.press('visit', submit)
    expect(submit).toHaveBeenCalledOnce()
  })

  it.each([1, 2])('edits only the item of duplicate-text reply %s before and after acknowledgement', async replyIndex => {
    const host = canvasHost([reviewCanvas({ agent: { enabled: false }, decisions: [] })])
    const s = await opened(host)
    s.say('p-1', '同樣的意見'); await s.settled()
    const threadId = s.detail().threads[0].id
    for (let n = 0; n < 2; n++) { s.say('p-1', '同樣的意見', reply(threadId)); await s.settled() }
    // Item order is independent of message order; provenance must survive both reads and writes.
    host.mock.canvases[0].threads[0].items.reverse(); await s.store.reread()
    const before = s.detail().threads[0], target = before.messages[replyIndex]
    expect(before.items.map(item => item.messageId).sort()).toEqual(before.messages.map(message => message.id).sort())
    const expected = before.items.map(item => ({ id: item.id, messageId: item.messageId, text: item.messageId === target.id ? '只有這則改過' : '同樣的意見' })).sort((a, b) => a.id.localeCompare(b.id))
    const held = gate(); host.hold.set('canvas.editMessage', held.promise)
    s.say('p-1', '只有這則改過', edit(threadId, target.id, target.body))
    const items = () => s.detail().threads[0].items.map(({ id, messageId, text }) => ({ id, messageId, text })).sort((a, b) => a.id.localeCompare(b.id))
    expect(items()).toEqual(expected)
    host.hold.clear(); held.release(); await s.settled()
    expect(items()).toEqual(expected)
    expect(s.detail().threads[0].messages.map(message => message.body)).toEqual(before.messages.map(message => message.id === target.id ? '只有這則改過' : '同樣的意見'))
    expect(s.store.unsent()).toEqual([])
  })

  it('shows a comment at once and reconciles it with the read without a duplicate', async () => {
    const host = canvasHost()
    let release!: () => void
    host.hold.set('canvas.comment', new Promise<void>(resolve => { release = resolve }))
    const s = await opened(host)
    expect(s.say('p-1', '  太擠 ')).toMatchObject({ key: 'page:p-1\n  太擠 ', itemId: expect.any(String) })
    expect(s.detail().threads).toMatchObject([{ number: 1, messages: [{ body: '太擠' }], items: [{ state: 'open', text: '太擠' }] }])
    expect(s.detail().canvas.counts.open).toBe(1)
    expect(s.store.openCount('visit')).toBe(1)
    const id = s.detail().threads[0].id
    expect(s.store.openIds('visit')).toEqual([s.detail().threads[0].items[0].id])
    release(); await s.settled()
    expect(s.detail().threads.map(entry => entry.id)).toEqual([id])
    expect(s.ops()).toEqual([])
    expect(host.calls('canvas.comment')).toMatchObject([{ id, canvasId: 'c1', body: '太擠', cropPath: '/store/crop.png', anchor: { pageId: 'p-1', blockId: null }, anchorRev: 1 }])
  })

  it('a failed comment keeps its words and 重試 repeats the same ids; pressing it twice sends once', async () => {
    const s = await opened()
    s.fail.set('canvas.comment', OFFLINE)
    s.say('p-1', '太擠'); await s.settled()
    expect(s.store.unsent()).toMatchObject([{ text: '太擠', pageId: 'p-1', error: '連線逾時', op: { state: 'failed', refused: false } }])
    expect(s.bodies()).toEqual([['太擠']])
    s.fail.clear()
    const [{ key }] = s.ops()
    s.store.retry('c1', key); s.store.retry('c1', key); await s.settled()
    const [first, second, third] = s.calls('canvas.comment')
    expect(second).toEqual(first)
    expect(third).toBeUndefined()
    expect(s.words()).toEqual([])
  })

  it('one at a time, in the order they were written', async () => {
    const s = await opened(), { promise, release } = gate()
    s.hold.set('canvas.comment', promise); s.say('p-1', 'first'); s.say('p-2', 'second')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(s.calls('canvas.comment')).toHaveLength(1)
    s.hold.clear(); release(); await s.settled()
    expect(s.mock.canvases[0].threads.map(entry => entry.messages[0].body)).toEqual(['first', 'second'])
  })

  it('an accepted write that the running read did not see yet stays in view', async () => {
    const s = await opened()
    let release!: () => void
    s.hold.set('canvas.list', new Promise<void>(resolve => { release = resolve }))
    const reading = s.store.reread()
    s.say('p-1', '太擠'); await s.store.idleQueue()
    release(); s.hold.clear(); await reading
    expect(s.bodies()).toEqual([['太擠']])
    await s.settled()
    expect(s.bodies()).toEqual([['太擠']])
    expect(s.ops()).toEqual([])
  })

  it('a crop is made from the picture the mark was drawn on, whatever was published since', async () => {
    const s = await opened(), drawn = picture('r1-1')
    s.store.type('c1', pageSlot('p-1'), { kind: 'new', anchor: { pageId: 'p-1', blockId: 'after', shape: { kind: 'point', x: 0.5, y: 0.5 } }, anchorRev: 1, image: drawn }, '太擠')
    s.mock.publish('c1', repaint('p-1')); await s.store.reread()
    s.store.settle('c1', pageSlot('p-1')); await s.settled()
    expect(vi.mocked(uploadCrop).mock.calls[0][2]).toMatchObject({ image: drawn, number: 1 })
    expect(s.calls('canvas.comment')).toMatchObject([{ anchorRev: 1 }])
  })

  it('a comment whose picture is being uploaded can be taken back', async () => {
    const s = await opened()
    let release!: () => void
    vi.mocked(uploadCrop).mockImplementation(() => new Promise(resolve => { release = () => resolve(null) }))
    s.say('p-1', '太擠'); await Promise.resolve(); await Promise.resolve()
    s.store.write('c1', { kind: 'remove', threadId: s.detail().threads[0].id }); release(); await s.settled()
    expect(s.calls('canvas.comment')).toEqual([])
    expect(s.detail().threads).toEqual([])
  })

})

describe('words are never lost', () => {
  it('an answer that was lost: not posted twice, and words changed since go as an edit of what arrived', async () => {
    const s = await opened()
    s.after.set('canvas.comment', () => { throw OFFLINE }); s.fail.set('canvas.list', OFFLINE)
    s.say('p-1', '太擠'); await s.store.idleQueue()
    const { messages, id } = s.detail().threads[0]
    s.store.write('c1', { kind: 'edit', threadId: id, messageId: messages[0].id, body: '太擠，改寬', expected: '太擠' }); await s.store.idleQueue()
    expect(s.bodies()).toEqual([['太擠，改寬']])
    s.fail.clear(); s.after.clear(); await s.settled()
    expect(s.mock.canvases[0].threads).toMatchObject([{ messages: [{ body: '太擠，改寬' }], items: [{ text: '太擠，改寬' }] }])
    expect(s.words()).toEqual([])
  })

  it('the read that shows the older words lands while the newer ones are on their way', async () => {
    const s = await opened()
    s.after.set('canvas.comment', () => { throw OFFLINE }); s.fail.set('canvas.list', OFFLINE)
    s.say('p-1', '舊字'); await s.store.idleQueue()
    let release!: () => void
    s.hold.set('canvas.comment', new Promise<void>(resolve => { release = resolve })); s.after.clear(); s.fail.clear()
    const { id, messages } = s.detail().threads[0]
    s.store.write('c1', { kind: 'edit', threadId: id, messageId: messages[0].id, body: '新字', expected: '舊字' })
    await s.store.reread(); release(); s.hold.clear(); await s.settled()
    expect(s.mock.canvases[0].threads[0].messages[0].body).toBe('新字')
    expect(s.words()).toEqual([])
  })

  it('arrived, reworded elsewhere and changed here: both wordings stay, nothing is overwritten unasked', async () => {
    const s = await opened()
    s.after.set('canvas.comment', () => { throw OFFLINE }); s.fail.set('canvas.list', OFFLINE)
    s.say('p-1', '原句'); await s.store.idleQueue()
    const { id, messages } = s.detail().threads[0]
    s.store.write('c1', { kind: 'edit', threadId: id, messageId: messages[0].id, body: '我改的', expected: '原句' }); await s.store.idleQueue()
    s.mock.call('canvas.editMessage', { messageId: messages[0].id, body: '手機改的' })
    s.fail.clear(); s.after.clear(); await s.settled()
    expect(s.bodies()).toEqual([['手機改的']])
    expect(s.words()).toEqual(['我改的'])
    s.store.retry('c1', s.ops()[0].key); await s.settled()
    expect(s.bodies()).toEqual([['我改的']])
  })

  it.each(['running', 'failed', 'answered'] as const)('an edit after %s keeps the original and reconciles its new message after a lost response', async status => {
    const original = thread(1, 'p-1', '@agent 原本的問題')
    if (status === 'answered') original.messages.push({ id: 'agent-one', threadId: original.id, author: { kind: 'agent' }, body: '原本的回答', createdAt: original.messages[0].createdAt + 1, editedAt: null })
    else original.agent = { status }
    const s = await opened(canvasHost([reviewCanvas({ threads: [original] })]))
    const pause = gate()
    s.hold.set('canvas.editMessage', pause.promise)
    s.say('p-1', '@agent 改過的問題', edit(original.id, original.messages[0].id, original.messages[0].body))
    expect(s.bodies()[0]).toContain('@agent 原本的問題')
    expect(s.bodies()[0]).toContain('@agent 改過的問題')
    s.after.set('canvas.editMessage', () => { throw OFFLINE })
    pause.release(); await s.store.idleQueue(); s.after.clear(); await s.settled()
    expect(s.words()).toEqual([])
    expect(s.bodies()[0].filter(body => body === '@agent 改過的問題')).toHaveLength(1)
    expect(s.bodies()[0]).toContain('@agent 原本的問題')
  })

  it('a reply to a comment that was taken back is listed with its page, can become a comment of its own, or be given up', async () => {
    for (const choice of ['retry', 'discard'] as const) {
      const s = await opened(canvasHost([reviewCanvas({ threads: [thread(1, 'p-2', 'x')] })]))
      s.mock.call('canvas.removeThread', { threadId: 't1' })
      s.say('p-2', '補充', reply('t1')); await s.settled()
      expect(s.detail().threads).toEqual([])
      expect(s.store.unsent()).toMatchObject([{ text: '補充', canvasId: 'c1', pageId: 'p-2', error: '這則留言已移除。' }])
      s.store[choice]('c1', s.ops()[0].key); await s.settled()
      expect(s.words()).toEqual([])
      expect(s.bodies()).toEqual(choice === 'retry' ? [['補充']] : [])
      if (choice === 'retry') expect(s.detail().threads[0].anchor).toEqual(pageAnchor('p-2'))
    }
  })

  it('taking back a comment that is still being sent takes its replies, edits and drafts along, also when sending failed', async () => {
    for (const failing of [true, false]) {
      const s = await opened()
      const { promise, release, fail } = gate()
      s.hold.set('canvas.comment', promise)
      s.say('p-1', '太擠')
      const { id, messages } = s.detail().threads[0]
      s.say('p-1', '再說', reply(id)); s.store.type('c1', pageSlot('p-1'), reply(id), '打到一半')
      s.store.type('c1', pageSlot('p-2'), onPage('p-2'), '別頁')
      s.store.write('c1', { kind: 'edit', threadId: id, messageId: messages[0].id, body: '改', expected: '太擠' })
      s.store.write('c1', { kind: 'remove', threadId: id })
      expect(s.detail().threads).toEqual([])
      if (failing) fail(OFFLINE); else release()
      s.hold.clear(); await s.settled()
      expect(s.detail().threads).toEqual([])
      expect(s.mock.canvases[0].threads).toEqual([])
      expect(s.words()).toEqual(['別頁'])
    }
  })

  it('two edits in a row while offline are one, and one that had arrived is the base of the next', async () => {
    const s = await opened(withThread())
    const { promise, fail } = gate()
    s.hold.set('canvas.editMessage', promise)
    s.say('p-1', '第二版', edit('t1', 'm1', '太擠')); s.say('p-1', '第三版', edit('t1', 'm1', '第二版'))
    s.fail.set('canvas.editMessage', OFFLINE); fail(OFFLINE); s.hold.clear(); await s.settled()
    expect(s.words()).toEqual(['第三版'])
    s.fail.clear(); s.after.set('canvas.editMessage', () => { throw OFFLINE }); s.fail.set('canvas.list', OFFLINE)
    s.store.retry('c1', s.ops()[0].key); await s.store.idleQueue()
    s.store.write('c1', { kind: 'edit', threadId: 't1', messageId: 'm1', body: '第四版', expected: '第三版' }); await s.store.idleQueue()
    s.after.clear(); s.fail.clear(); s.store.retry('c1', s.ops()[0].key); await s.settled()
    expect(s.bodies()).toEqual([['第四版']])
    expect(s.words()).toEqual([])
  })

  it('a refused rewording shows the newer text, keeps what was typed and goes only when asked again', async () => {
    const s = await opened(withThread())
    s.mock.call('canvas.editMessage', { messageId: 'm1', body: '手機上改過的' })
    s.say('p-1', '太擠，改寬', edit('t1', 'm1', '太擠')); await s.settled()
    expect(s.bodies()).toEqual([['手機上改過的']])
    expect(s.store.unsent()).toMatchObject([{ text: '太擠，改寬', error: '這則意見已在別處改過，請看過再改。' }])
    s.store.settleTyped(); await s.settled()
    expect(s.mock.canvases[0].threads[0].messages[0].body).toBe('手機上改過的')
    s.store.retry('c1', s.ops()[0].key); await s.settled()
    expect(s.bodies()).toEqual([['太擠，改寬']])
  })

  it('a place that is not there any more moves to one that is, a used id gets a new one, and a lost crop is made again', async () => {
    const s = await opened(canvasHost([reviewCanvas({ docs: [reviewDoc(), { ...reviewDoc(2), pages: reviewDoc(2).pages.slice(0, 1) }], revisions: [{ rev: 1, visitId: 'visit', recordId: null, createdAt: 1 }, { rev: 2, visitId: 'visit', recordId: null, createdAt: 2 }] })]))
    s.say('p-2', '頁不在', { kind: 'new', anchor: { pageId: 'p-2', blockId: 'after', shape: { kind: 'point', x: 0.5, y: 0.5 } }, anchorRev: 2, image: null }); await s.settled()
    s.say('p-1', '圖不在', { kind: 'new', anchor: { pageId: 'p-1', blockId: 'before', shape: { kind: 'point', x: 0.5, y: 0.5 } }, anchorRev: 2, image: null }); await s.settled()
    expect(s.detail().threads.map(entry => [entry.anchor, entry.anchorRev])).toEqual([[pageAnchor('p-1'), 2], [pageAnchor('p-1'), 2]])
    s.store.write('c1', { kind: 'comment', threadId: s.detail().threads[0].id, messageId: 'mx', itemId: 'ix', anchor: pageAnchor('p-1'), anchorRev: 2, image: null, number: 3, body: '識別碼用過' }, 'p-1'); await s.settled()
    expect(s.words()).toEqual([])
    vi.mocked(uploadCrop).mockResolvedValueOnce('/gone.png'); s.say('p-1', '附圖'); await s.settled()
    expect(s.store.unsent()).toMatchObject([{ error: '附件不在允許的位置。' }])
    s.store.retry('c1', s.ops()[0].key); await s.settled()
    expect(s.words()).toEqual([])
    expect(s.bodies()).toEqual([['頁不在'], ['圖不在'], ['識別碼用過'], ['附圖']])
  })

  it('an answer that refuses the same place again is not asked forever', async () => {
    const s = await opened()
    s.fail.set('canvas.comment', new CallError('留言的頁或圖不在這個版本裡。', true, 'canvas_anchor_missing'))
    s.say('p-9', '哪裡都不在'); await s.settled()
    expect(s.words()).toEqual(['哪裡都不在'])
    expect(s.calls('canvas.comment').length).toBeLessThan(4)
  })

})

describe('two windows on one device', () => {
  const stored = () => new Promise(resolve => setTimeout(resolve, 40))
  /** Another window: a store of its own over the same daemon and storage. */
  async function another(host: CanvasHost) {
    const store = new CanvasStore(host.client, 'task')
    store.open('c1'); await store.localReady(); await store.reread()
    return { store, words: () => store.unsent().map(word => word.text), settled: async () => { await store.idleQueue(); await store.reread(); await store.idleQueue(); await store.reread() } }
  }
  const posted = (host: CanvasHost) => host.mock.canvases[0].threads.map(entry => entry.messages.map(message => message.body))

  it('both post it before either row is gone: one message, whatever it is about', async () => {
    for (const target of [onPage('p-1'), reply('t1'), { kind: 'reopen', threadId: 't2', itemId: 'i2' } as DraftTarget]) {
      const host = canvasHost([secondRound({ threads: [thread(1, 'p-1', '一'), thread(2, 'p-2', '二', 'done')] })]), a = await opened(host)
      a.store.type('c1', pageSlot('p-1'), target, '同一句'); await stored()
      const b = await another(host)
      // Typing in it makes it this window's own words again: the row cannot stop it.
      b.store.type('c1', pageSlot('p-1'), target, '同一句')
      a.store.settle('c1', pageSlot('p-1')); b.store.settle('c1', pageSlot('p-1'))
      await a.settled(); await b.settled()
      expect(posted(host).flat().filter(body => body === '同一句')).toHaveLength(1)
      expect([a.words(), b.words()]).toEqual([[], []])
    }
  })

  it('other words typed over a draft that was posted meanwhile are a comment of their own', async () => {
    for (const reads of [true, false]) {
      const host = canvasHost(), a = await opened(host)
      a.store.type('c1', pageSlot('p-1'), onPage('p-1'), '太擠'); await stored()
      const b = await another(host)
      a.store.settle('c1', pageSlot('p-1')); await a.settled()
      b.store.type('c1', pageSlot('p-1'), onPage('p-1'), '字太小')
      if (reads) await b.store.reread()
      b.store.settle('c1', pageSlot('p-1')); await b.settled()
      expect(posted(host)).toEqual([['太擠'], ['字太小']])
      expect(b.words()).toEqual([])
    }
  })

  it('what one gave up the other does not post', async () => {
    const host = canvasHost(), a = await opened(host)
    host.fail.set('canvas.comment', OFFLINE); a.say('p-1', '不要了'); await a.store.idleQueue()
    a.store.type('c1', pageSlot('p-2'), onPage('p-2'), '這也不要了'); await stored()
    const b = await another(host)
    expect(b.words()).toEqual(['不要了', '這也不要了'])
    a.store.discard('c1', a.store.unsent()[0].key); a.store.clearDraft('c1', pageSlot('p-2')); host.fail.clear(); await a.settled(); await stored()
    b.store.retry('c1', b.store.unsent()[0].key); b.store.settle('c1', pageSlot('p-2')); await b.settled()
    expect(posted(host)).toEqual([])
    expect(b.words()).toEqual([])
  })

  it('taking stored words back in writes nothing: a row another window removes meanwhile stays removed', async () => {
    const host = canvasHost(), a = await opened(host)
    a.store.type('c1', pageSlot('p-2'), onPage('p-2'), '打到一半')
    host.fail.set('canvas.comment', OFFLINE); a.say('p-1', '送不出'); await a.store.idleQueue(); await stored()
    const put = vi.spyOn(IDBObjectStore.prototype, 'put')
    const b = await another(host); await stored()
    expect(b.words()).toEqual(['送不出', '打到一半'])
    expect(put).not.toHaveBeenCalled(); put.mockRestore()
    // Giving one up there removes its row here too.
    b.store.discard('c1', b.store.unsent()[0].key); b.store.clearDraft('c1', pageSlot('p-2')); await b.store.idleQueue(); host.fail.clear(); await b.settled(); await stored()
    expect(await readLocal(JSON.stringify([host.client.connection.url, 'task']))).toEqual([])
  })

})

describe('reads and writes that overlap', () => {
  it('everyone who asks while a read is under way shares the next one, and a read never overtakes another', async () => {
    const s = await opened(), answer = s.call.getMockImplementation()!
    let gets = 0
    s.call.mockImplementation(async (path, input) => {
      const result = await answer(path, input)
      // The first answer takes longest.
      if (path === 'canvas.get') await new Promise(resolve => setTimeout(resolve, gets++ ? 1 : 40))
      return result
    })
    const before = s.calls('canvas.list').length
    const say = (id: string) => s.mock.call('canvas.comment', { id, messageId: `${id}m`, itemId: `${id}i`, canvasId: 'c1', anchor: pageAnchor('p-1'), anchorRev: 1, body: id })
    say('a'); const first = s.store.refresh()
    await new Promise(resolve => setTimeout(resolve, 10))
    say('b'); await Promise.all([first, s.store.reread(), s.store.reread(), s.store.refresh()])
    await s.store.reread()
    expect(s.calls('canvas.list').length - before).toBe(3)
    expect(s.bodies()).toEqual([['a'], ['b']])
    expect(s.store.upToDate('c1')).toBe(true)
  })

  it('a comment that had arrived and was given up offline is taken back once the host answers, also after a reload', async () => {
    for (const reloads of [false, true]) {
      const host = canvasHost(), s = await opened(host)
      s.after.set('canvas.comment', () => { throw OFFLINE }); s.fail.set('canvas.list', OFFLINE)
      s.say('p-1', '不要了'); await s.store.idleQueue()
      s.fail.set('canvas.removeThread', OFFLINE); s.store.discard('c1', s.store.unsent()[0].key); await s.store.idleQueue()
      expect([s.store.get().notice, s.words(), s.bodies()]).toEqual(['', [], []])
      s.fail.clear(); s.after.clear()
      const now = reloads ? await reload(host) : s
      await now.settled()
      expect(host.mock.canvases[0].threads).toEqual([])
      expect(now.ops()).toEqual([])
    }
  })
})

describe('this device', () => {
  it('a half-typed comment and one that could not be sent survive a reload; neither is posted unasked', async () => {
    const host = canvasHost(), s = await opened(host)
    s.store.type('c1', pageSlot('p-2'), onPage('p-2'), '打到一半'); s.store.type('c1', pageSlot('p-3'), onPage('p-3'), ' ')
    s.fail.set('canvas.comment', OFFLINE); s.say('p-1', '送不出去'); await s.store.idleQueue()
    host.fail.clear()
    const again = await reload(host)
    expect(again.words().sort()).toEqual(['打到一半', '送不出去'])
    expect(again.store.unsent().find(word => word.op)).toMatchObject({ error: '連線逾時' })
    expect(again.store.settleTyped()).toEqual([]); await again.settled()
    expect(host.mock.canvases[0].threads).toEqual([])
    again.store.type('c1', pageSlot('p-2'), onPage('p-2'), '打完了')
    expect(again.store.settleTyped()).toHaveLength(1)
    again.store.retry('c1', again.ops()[0].key); await again.settled()
    expect(host.mock.canvases[0].threads.map(entry => entry.messages[0].body).sort()).toEqual(['打完了', '送不出去'])
    expect((await reload(host)).words()).toEqual([])
  })

  it('accepted and empty entries are not stored, and what is typed before the stored words are back leaves both', async () => {
    const host = canvasHost(), s = await opened(host)
    s.say('p-1', '送到了'); await s.settled()
    s.store.type('c1', pageSlot('p-2'), onPage('p-2'), '舊的'); await new Promise(resolve => setTimeout(resolve, 30))
    const scope = JSON.stringify([host.client.connection.url, 'task'])
    expect((await readLocal(scope)).map(row => row.draft?.text ?? row.op?.kind)).toEqual(['舊的'])
    resetCanvasStoresForTests(); await closeLocalForTests()
    const store = canvasStore(host.client, 'task')
    store.type('c1', pageSlot('p-2'), onPage('p-2'), '新的'); await store.localReady()
    expect(store.unsent().map(word => [word.text, word.pageId])).toEqual([['新的', 'p-2'], ['舊的', 'p-2']])
    expect(store.draft('c1', pageSlot('p-2'))?.text).toBe('新的')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect((await readLocal(scope)).map(row => row.draft?.text).sort()).toEqual(['新的', '舊的'].sort())
    // Only what was typed here goes by itself; the older words wait for the user.
    await store.reread()
    expect(store.settleTyped()).toHaveLength(1)
    const [older] = store.unsent().filter(word => word.draft)
    store.settle('c1', older.draft!.slot); await store.idleQueue()
    expect(host.mock.canvases[0].threads.map(entry => [entry.anchor.pageId, entry.messages[0].body])).toEqual([['p-1', '送到了'], ['p-2', '新的'], ['p-2', '舊的']])
  })

  it('two windows on one task keep each other’s rows', async () => {
    const host = canvasHost(), one = await opened(host)
    one.store.type('c1', pageSlot('p-1'), onPage('p-1'), '第一個視窗'); await new Promise(resolve => setTimeout(resolve, 20))
    resetCanvasStoresForTests()
    const two = canvasStore(host.client, 'task'); two.open('c1')
    two.type('c1', pageSlot('p-2'), onPage('p-2'), '第二個視窗'); await two.localReady()
    two.clearDraft('c1', pageSlot('p-2'))
    const again = await reload(host)
    expect(again.words()).toEqual(['第一個視窗'])
  })

  it('parks and restores several targets without posting, including late dictation and reload', async () => {
    const host = withThread(), s = await opened(host), slot = pageSlot('p-1')
    const point: DraftTarget = { kind: 'new', anchor: { pageId: 'p-1', blockId: 'after', shape: { kind: 'point', x: 0.5, y: 0.5 } }, anchorRev: 1, image: null }
    s.store.type('c1', slot, onPage('p-1'), '第一則')
    s.store.startDraft('c1', slot, point)
    s.store.dictate('c1', slot, point, '說的'); s.store.dictate('c1', slot, point, '再說')
    s.store.startDraft('c1', slot, reply('t1'), '回覆')
    s.store.dictate('c1', slot, point, '晚到的')
    expect(s.store.draft('c1', slot)).toMatchObject({ text: '說的 再說 晚到的', target: point })
    s.store.startDraft('c1', slot, onPage('p-1'))
    expect(s.store.draft('c1', slot)?.text).toBe('第一則')
    s.store.startDraft('c1', slot, reply('t1'))
    expect(s.store.draft('c1', slot)?.text).toBe('回覆')
    await s.settled()
    expect(s.calls('canvas.comment')).toHaveLength(0)
    expect(s.calls('canvas.reply')).toHaveLength(0)
    const again = await reload(host)
    expect(again.words().sort()).toEqual(['第一則', '回覆', '說的 再說 晚到的'].sort())
    again.store.startDraft('c1', slot, point)
    expect(again.store.draft('c1', slot)?.text).toBe('說的 再說 晚到的')
    again.store.settle('c1', slot); await again.settled()
    expect(again.calls('canvas.comment')).toHaveLength(1)
  })})

describe('the old viewer’s comments', () => {
  const comment = (id: string, over: Partial<ScreenComment> = {}): ScreenComment => ({ id, caseId: 'case-1', side: 'after', shape: { kind: 'point', point: { x: 0.25, y: 0.5 } }, text: `意見 ${id}`, createdAt: 1, ...over })
  const report = { cases: reviewDoc().pages.map((page, index) => ({ id: `case-${index + 1}`, title: page.title, group: page.group })) }
  function local(list: ScreenComment[], store: CanvasStore) {
    const state = { list }
    const notes = { current: () => state.list, clear: (sent: Array<Pick<ScreenComment, 'id' | 'text'>>) => { state.list = state.list.filter(entry => !sent.some(item => item.id === entry.id && item.text === entry.text)) }, remove: (id: string) => { state.list = state.list.filter(entry => entry.id !== id) } }
    return { state, adopt: () => store.adopt(notes, entry => placeOf(Object.values(store.get().details), report, entry)) }
  }

  it('become comments of the canvas, in order, with their place and number, and go once each has arrived', async () => {
    const s = await opened(), { state, adopt } = local([
      comment('b', { createdAt: 2, caseId: 'case-2', side: 'before', shape: { kind: 'region', points: rectanglePoints({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.1 }) } }),
      comment('a'), comment('c', { createdAt: 3, side: 'screen', shape: { kind: 'screen' } })
    ], s.store)
    adopt(); adopt()
    expect(s.words()).toEqual(['意見 a', '意見 b', '意見 c'])
    expect(state.list).toHaveLength(3)
    await s.settled(); adopt(); await s.settled()
    expect(state.list).toEqual([])
    expect(s.calls('canvas.comment')).toHaveLength(3)
    expect(vi.mocked(uploadCrop).mock.calls.map(([, , op]) => [op.number, op.image?.sha256])).toEqual([[1, picture('r1-1').sha256], [2, picture('before-2').sha256], [3, picture('r1-1').sha256]])
    const { threads } = s.mock.canvases[0]
    expect(threads.map(entry => [entry.id, entry.messages[0].id, entry.items[0].id])).toEqual([['a', 'a-message', 'a-item'], ['b', 'b-message', 'b-item'], ['c', 'c-message', 'c-item']])
    expect(threads[0].anchor).toEqual({ pageId: 'p-1', blockId: 'after', shape: { kind: 'point', x: 0.25, y: 0.5 } })
    const { shape } = threads[1].anchor
    expect(threads[1].anchor).toMatchObject({ pageId: 'p-2', blockId: 'before' })
    expect(shape.kind === 'region' && Object.values(shape.rect).map(value => Math.round(value * 100) / 100)).toEqual([0.2, 0.1, 0.4, 0.6])
    expect(threads[2].anchor).toEqual(pageAnchor('p-1'))
  })

  it('one refusal does not stop the rest, none is cleared before it arrived, and each snapshot tries again', async () => {
    const s = await opened(), { state, adopt } = local([comment('long', { text: 'x'.repeat(4001) }), comment('b', { createdAt: 2 }), comment('c', { createdAt: 3 })], s.store)
    s.fail.set('canvas.comment', OFFLINE); adopt(); await s.settled()
    expect(state.list).toHaveLength(3)
    expect(s.store.unsent()).toHaveLength(3)
    s.fail.clear(); adopt(); await s.settled()
    expect(state.list.map(entry => entry.id)).toEqual(['long'])
    // No canvas can hold it: it is listed, with the exits of words that have no place.
    expect(s.store.unsent()).toMatchObject([{ key: 'local:long', op: null }])
    const tried = s.calls('canvas.comment').length
    adopt(); await s.settled()
    expect(s.calls('canvas.comment')).toHaveLength(tried)
    s.store.dropStray('long'); adopt()
    expect(state.list).toEqual([])
    expect(s.words()).toEqual([])
  })

  it('one that had arrived and was reworded on a canvas is neither overwritten nor cleared', async () => {
    const s = await opened(), { state, adopt } = local([comment('a')], s.store)
    s.mock.call('canvas.comment', { id: 'a', messageId: 'a-message', itemId: 'a-item', canvasId: 'c1', anchor: { pageId: 'p-1', blockId: 'after', shape: { kind: 'point', x: 0.25, y: 0.5 } }, anchorRev: 1, body: '意見 a', cropPath: null })
    s.mock.call('canvas.editMessage', { messageId: 'a-message', body: '手機改過的' }); await s.store.reread()
    adopt(); await s.settled()
    expect(state.list).toHaveLength(1)
    expect(s.words()).toEqual(['意見 a'])
    expect(s.bodies()).toEqual([['手機改過的']])
  })

  it('one whose page is not on the canvas is listed until it is given up', async () => {
    const s = await opened(), { state, adopt } = local([comment('gone', { caseId: 'case-99' }), comment('a', { createdAt: 2 })], s.store)
    adopt(); await s.settled(); adopt()
    expect(state.list.map(entry => entry.id)).toEqual(['gone'])
    expect(s.store.unsent()).toMatchObject([{ key: 'local:gone', text: '意見 gone' }])
    const before = s.store.get(); adopt()
    expect(s.store.get()).toBe(before)
    s.store.dropStray('gone')
    expect(state.list).toEqual([])
    expect(s.words()).toEqual([])
  })

})

describe('decisions', () => {
  it.each([
    { changes: ['update'], legacy: true },
    { changes: ['delete', 'restore'], legacy: false },
    { changes: ['delete', 'restore', 'delete', 'restore', 'delete'], legacy: false }
  ])('restores and saves a conflicting decision draft after reload: $changes, legacy=$legacy', async ({ changes, legacy }) => {
    const decision = { id: 'decision', canvasId: 'c1', scope: 'canvas' as const, text: 'Original', quote: 'User quote', messageId: 'm1', supersededBy: null }
    const host = withThread('Question', { agent: { enabled: true }, decisions: [decision] }), s = await opened(host)
    s.store.saveDecisionDraft(decision.id, 'Local draft', decision)
    let target = decision.id, removed = false
    for (const [index, change] of changes.entries()) {
      host.mock.call('canvas.updateDecision', { id: target, ...(change === 'delete' ? { remove: true } : { text: `Remote ${index}`, restore: change === 'restore' }) })
      removed = change === 'delete'
      if (!removed) target = host.mock.canvases[0].decisions!.find(entry => !entry.supersededBy)!.id
    }
    const next = await reload(host), snapshot = next.detail()
    if (legacy) delete snapshot.decisionSuccessors
    const edits = next.store.decisionEdits(snapshot)
    expect(edits).toMatchObject([{ id: decision.id, text: 'Local draft', original: { id: decision.id, text: 'Original', quote: 'User quote' },
      restoreId: target, current: removed ? null : { id: target, text: `Remote ${changes.length - 1}` } }])
    const submit = vi.fn(async () => '')
    await next.store.press('visit', submit); expect(submit).not.toHaveBeenCalled()
    const edit = edits[0]
    host.mock.call('canvas.updateDecision', { id: edit.current?.id ?? edit.restoreId, text: edit.text, ...(!edit.current ? { restore: true } : {}) })
    await next.store.reread()
    expect(next.detail().decisions!.filter(entry => !entry.supersededBy)).toMatchObject([{ text: 'Local draft', quote: 'User quote' }])
    next.store.saveDecisionDraft(decision.id, null)
    await next.store.press('visit', submit); expect(submit).toHaveBeenCalledOnce()
  })

  it('answers the revision last looked at in this visit, else the listed one', async () => {
    const s = await opened()
    expect(s.store.revisions('visit')).toEqual({ c1: 1 })
    s.store.markShown('c1', 1, 'p-1')
    s.mock.publish('c1', repaint('p-1')); await s.store.reread()
    expect(s.store.revisions('visit')).toEqual({ c1: 1 })
    s.store.refuse('visit', [{ canvasId: 'c1', title: '測試結果', rev: 2, pages: [{ id: 'p-1', title: '調整售價' }] }]); s.store.openSheet(null)
    // Behind the sheet, on another page, or at an older revision the update has not been looked at.
    s.store.markShown('c1', 2, 'p-1'); expect(s.store.get().changed).toHaveLength(1)
    s.store.closeSheet()
    s.store.markShown('c1', 2, 'p-3'); s.store.markShown('c1', 1, 'p-1'); expect(s.store.get().changed).toHaveLength(1)
    s.store.markShown('c1', 2, 'p-1')
    expect(s.store.revisions('visit')).toEqual({ c1: 2 })
    expect(s.store.get().changed).toEqual([])
    // The next visit starts over.
    s.mock.canvases[0].decisionVisitId = 'next'; s.mock.publish('c1', repaint('p-2')); await s.store.reread()
    expect(s.store.revisions('next')).toEqual({ c1: 3 })
  })

  it('carries an unowned source with no open items only after it was shown for this decision', async () => {
    const fixture = sourceCanvas(); fixture.decisionVisitId = null; fixture.threads = []
    const s = await opened(canvasHost([fixture]))
    const leave = s.store.card('visit')
    expect(s.store.revisions('visit')).toEqual({})
    s.store.markShown('c1', 2, 'p-1')
    expect(s.store.revisions('visit')).toEqual({ c1: 2 })
    s.mock.publish('c1', doc => ({ ...doc, pages: doc.pages.map(page => ({ ...page, title: 'New proposal' })) })); await s.store.reread()
    expect(s.store.revisions('visit')).toEqual({ c1: 2 })
    expect(s.mock.complete('visit', s.store.revisions('visit'), [])).toMatchObject({ ok: false, canvasChanged: [{ canvasId: 'c1', rev: 3 }] })
    s.store.markShown('c1', 3, 'p-1')
    expect(s.mock.complete('visit', s.store.revisions('visit'), [])).toEqual({ ok: true })
    leave(); const leaveNext = s.store.card('next')
    expect(s.store.revisions('next')).toEqual({})
    s.store.markShown('c1', 3, 'p-1')
    expect(s.store.revisions('next')).toEqual({ c1: 3 })
    leaveNext()
  })

  it('the sheet ends with the last card of its visit, not with another’s', async () => {
    const { store } = await opened(), first = store.card('a'), second = store.card('a'), other = store.card('b')
    store.openSheet('merged', 'a')
    other(); first(); expect(store.get().sheet).toEqual({ key: 'merged' })
    second(); expect(store.get().sheet).toBeNull()
  })

  it('of several details the last one shown has the viewer, and the one under it again when that goes', async () => {
    const { store } = await opened(), under = store.show(), top = store.show()
    expect(store.get().shownBy).toBe(top.id)
    store.openView({ canvasId: 'c1', pageId: null, mode: 'auto', from: null })
    const third = store.show(); under.hide()
    expect(store.get()).toMatchObject({ shownBy: third.id, view: { canvasId: 'c1' } })
    third.hide(); expect(store.get()).toMatchObject({ shownBy: top.id, view: null })
    top.hide(); expect(store.get().shownBy).toBe(0)
  })

})

describe('pictures', () => {
  const image = (name: string) => picture(name)
  function loader() {
    const host = canvasHost(), bytes = 'A'.repeat(30_000_000)
    host.call.mockImplementation(async (_path, input) => ({ ...(input as object), mimeType: 'image/png', dataBase64: bytes }))
    return { ...host, load: (name: string) => loadCanvasImage(host.client, 'c1', image(name), 'full'), reads: (name: string) => host.calls('canvas.asset').filter(input => (input as { sha256: string }).sha256 === image(name).sha256).length }
  }
  it('the least recently used go first once the room is full', async () => {
    const { load, reads } = loader()
    for (const name of ['a', 'b', 'c']) await load(name)
    await load('a'); await load('d'); await load('a')
    expect([reads('a'), reads('b')]).toEqual([1, 1])
    await load('c'); await load('b')
    expect([reads('a'), reads('b'), reads('c')]).toEqual([1, 2, 1])
  })
})

describe('seen marks', () => {
  it('a page looked at is marked here at once, stays marked after a newer read, and never goes back', async () => {
    const s = await opened()
    s.store.markSeen('c1', 'p-1', 1); s.store.markSeen('c1', 'p-1', 1)
    expect(s.detail().seen).toEqual({ 'p-1': 1 })
    await waitFor(() => expect(s.mock.canvases[0].seen).toEqual({ 'p-1': 1 }))
    expect(s.calls('canvas.markSeen')).toHaveLength(1)
    s.mock.publish('c1', repaint('p-1')); await s.store.reread()
    expect(s.detail().seen).toEqual({ 'p-1': 1 })
    s.mock.call('canvas.markSeen', { canvasId: 'c1', pageId: 'p-1', rev: 2 }); s.mock.publish('c1', repaint('p-2')); await s.store.reread()
    expect(s.detail().seen).toEqual({ 'p-1': 2 })
    s.store.markSeen('c1', 'p-1', 1)
    expect(s.detail().seen).toEqual({ 'p-1': 2 })
  })

})

describe('things that moved', () => {
  const grouped = () => canvasHost([reviewCanvas({ docs: [groupedDoc()] })])
  it('a restored single-section draft never becomes the words for a different item on the same page', async () => {
    const doc = regroup(reviewDoc(), [{ id: 'a-one', title: 'Together', items: ['p-1'] }])
    const host = canvasHost([reviewCanvas({ docs: [doc] })]), s = await opened(host)
    const draft = s.store.pageDraft(s.detail(), 'a-one')
    s.store.type('c1', draft.slot, draft.target, 'For the first item')
    host.mock.publish('c1', current => regroup(current, [{ id: 'a-one', title: 'Together', items: ['p-2'] }]))
    const restored = await reload(host)
    expect(restored.store.pageDraft(restored.detail(), 'a-one').text).toBe('')
    expect(restored.words()).toContain('For the first item')
    restored.store.settle('c1', draft.slot); await restored.settled()
    expect(pageThreads(restored.detail().doc, restored.detail().threads, 'p-1')).toHaveLength(1)
  })
  it('a draft for a thing is posted to it after the stage regrouped, on the revision it was written on', async () => {
    const host = grouped(), s = await opened(host), slot = pageSlot('a-1', 'p-5')
    s.store.type('c1', slot, s.store.pageDraft(s.detail(), 'a-1', 'p-5').target, '要在實機跑')
    expect(s.store.unsent()).toMatchObject([{ pageId: 'a-1', text: '要在實機跑' }])
    host.mock.publish('c1', doc => regroup(doc, [])); await s.store.reread()
    s.store.settle('c1', slot); await s.settled()
    expect(host.mock.canvases[0].threads).toMatchObject([{ anchor: { pageId: 'a-1', blockId: 'p-5', shape: { kind: 'page' } }, anchorRev: 1 }])
    expect(pageThreads(s.detail().doc, s.detail().threads, 'p-5')).toHaveLength(1)
  })
})

describe('rules', () => {
  const read = async (canvas = secondRound()) => (await opened(canvasHost([canvas]))).detail()
  const draft = (target: DraftTarget, text = '還是不對'): CanvasDraft => ({ id: 'n', slot: pageSlot('p-1'), text, target, live: true })
  it('lists what the last decision sent, with what the user already answered and anything older still waiting', async () => {
    const sent = (number: number, state: 'verified' | 'done' | 'open', visit: string | null) => { const entry = thread(number, `p-${number}`, `${number}`, state); entry.items[0].sentVisitId = visit; return entry }
    const revisions = [1, 2, 3].map(rev => ({ rev, visitId: `visit-${rev}`, recordId: null, createdAt: rev }))
    const detail = await read(secondRound({ decisionVisitId: 'visit-3', revisions, docs: [reviewDoc(), reviewDoc(), reviewDoc()], threads: [sent(1, 'verified', 'visit-2'), sent(2, 'verified', 'visit-1'), sent(3, 'done', 'visit-1'), thread(4, 'p-1', 'open')] }))
    expect(roundItems(detail).map(({ item, page }) => [item.id, page?.id])).toEqual([['i1', 'p-1'], ['i3', 'p-3']])
    expect(roundWaits(detail)).toBe(true)
    expect([1, 2, 3].map(rev => roundOf(detail, rev))).toEqual([1, 2, 3])
  })
  it('going on about a reported item reopens it; about an open one it only adds words', async () => {
    const detail = await read()
    expect(writeOf(draft(reply('t1')), detail, 9)).toMatchObject({ kind: 'reopen', itemId: 'i1', newItemId: 'n-item' })
    // A step that did not report it: the waiting decision can still answer.
    expect(writeOf(draft(reply('t3')), detail, 9)).toMatchObject({ kind: 'reopen', itemId: 'i3' })
    expect(writeOf({ ...draft({ kind: 'reopen', threadId: 't2', itemId: 'i2' }), slot: reopenSlot('i2') }, detail, 9)).toMatchObject({ kind: 'reopen', itemId: 'i2' })
    const open = await read(reviewCanvas({ threads: [thread(1, 'p-1', 'a')] }))
    expect(writeOf(draft(reply('t1')), open, 9)).toMatchObject({ kind: 'reply', itemId: null })
    expect(writeOf(draft(edit('t1', 'm1', 'a'), 'a'), open, 9)).toBeNull()
    const working = await read(secondRound({ decisionVisitId: null }))
    expect(writeOf(draft(reply('t3')), working, 9)).toMatchObject({ kind: 'reply', itemId: expect.any(String) })
  })
  it.each(['answered', 'ask', 'declined'] as const)('a completed %s stays a conversation, while a withdrawn item stays withdrawn', async kind => {
    const handled = thread(1, 'p-1', '@agent Explain', 'dropped')
    Object.assign(handled.items[0], { messageId: 'm1', handledByAgent: true, updatedAt: 2 })
    handled.messages.push({ id: 'agent:m1', threadId: 't1', author: { kind: 'agent' }, body: 'Explanation', createdAt: 2, editedAt: null,
      results: [{ id: 'outcome', kind, text: 'Explanation', ...(kind === 'ask' ? { options: ['First', 'Second'] } : {}), ...(kind === 'declined' ? { locations: ['src/catalog.ts'] } : {}) }] })
    const removed = thread(2, 'p-1', 'Withdrawn', 'dropped')
    const detail = await read(reviewCanvas({ agent: { enabled: true }, threads: [handled, removed] }))
    expect(itemCounts(detail.threads)).toMatchObject({ open: 0, dropped: 1 })
    expect(openItems(detail.threads)).toBe(0)
    expect(detail.threads.map(entry => withdrawn(entry.items[0]))).toEqual([false, true])
    expect(writeOf(draft(reply('t1'), '@agent Continue'), detail, 3)).toMatchObject({ kind: 'reply', threadId: 't1', itemId: 'n-item' })
    const op: CanvasOp = { kind: 'restore', threadId: 't1', itemId: 'i1', key: 'restore', at: 3, state: 'sending', error: '', refused: false, code: '', ackSeq: 0, pageId: 'p-1', tried: [] }
    const restored = projectDetail(detail, [op])
    expect(restored.threads[0].items[0].handledByAgent).toBeUndefined()
    expect(restored.canvas.counts).toMatchObject({ open: 1, dropped: 1 })
  })
  it('only what belongs to the open item can be reworded', () => {
    const entry = thread(1, 'p-1', 'first', 'done')
    entry.messages.push({ ...entry.messages[0], id: 'm2', body: 'again', createdAt: 9 }); entry.items.push({ ...entry.items[0], id: 'i2', state: 'open', createdAt: 9 })
    expect(entry.messages.map(message => editable(entry, message))).toEqual([false, true])
  })

  const answered = (seenAt?: number) => {
    const original = { ...thread(1, 'p-1', 'Question'), ...(seenAt === undefined ? {} : { seenAt }) }
    original.messages.push({ id: 'answer', threadId: 't1', author: { kind: 'agent' }, body: 'Done', createdAt: 5, editedAt: null })
    return withThread('Question', { threads: [original] })
  }
  it('an opened thread is read here at once, stays read after a newer read, and one that could not be told is taken back', async () => {
    const s = await opened(answered(1)), unread = () => unreadReplies(s.detail().threads[0])
    expect(unread()).toBe(1)
    s.store.markThreadSeen('c1', 't1', 5); s.store.markThreadSeen('c1', 't1', 5)
    expect(unread()).toBe(0)
    await waitFor(() => expect(s.mock.canvases[0].threads[0].seenAt).toBe(5))
    expect(s.calls('canvas.markThreadSeen')).toHaveLength(1)
    await s.store.reread()
    expect(unread()).toBe(0)
    const failing = await opened(answered(1))
    failing.fail.set('canvas.markThreadSeen', OFFLINE)
    failing.store.markThreadSeen('c1', 't1', 5)
    await waitFor(() => expect(unreadReplies(failing.detail().threads[0])).toBe(1))
  })

  it('a daemon that keeps no thread marks shows nothing unread and is never asked', async () => {
    const s = await opened(answered())
    expect(unreadReplies(s.detail().threads[0])).toBe(0)
    s.store.markThreadSeen('c1', 't1', 5)
    expect(s.calls('canvas.markThreadSeen')).toEqual([])
  })
})

describe('host draft migration boundaries', () => {
  it('merges typing during restoration and waits for durable writes before allowing a decision', async () => {
    const gate = { read: (_: string) => {}, write: () => {} }
    const read = new Promise<string>(resolve => { gate.read = resolve }), write = new Promise<void>(resolve => { gate.write = resolve })
    const request = vi.fn((name: string) => name === 'decisionDraftsRead' ? read : write)
    vi.stubGlobal('atelierView', { requestHost: request })
    const store = new CanvasStore(canvasHost().client, 'task')
    store.saveDecisionDraft('new', 'typed while loading')
    gate.read(JSON.stringify({ old: { text: 'legacy words' } }))
    await waitFor(() => expect(request).toHaveBeenCalledWith('decisionDraftsWrite', expect.objectContaining({ id: 'new', draft: { text: 'typed while loading' } })))
    expect(store.decisionDraft('old')).toBe('legacy words')
    expect(store.decisionDraft('new')).toBe('typed while loading')
    expect(store.decisionDraftError()).not.toBe('')
    gate.write()
    await waitFor(() => expect(store.decisionDraft('old')).toBe('legacy words'))
  })
  it('does not overwrite unread legacy storage after restoration fails', async () => {
    const request = vi.fn(async (name: string) => { if (name === 'decisionDraftsRead') throw new Error('storage unavailable') })
    vi.stubGlobal('atelierView', { requestHost: request })
    const store = new CanvasStore(canvasHost().client, 'task')
    store.saveDecisionDraft('new', 'retained in memory')
    await waitFor(() => expect(store.decisionDraftError()).toContain('請保留畫面'))
    expect(request).toHaveBeenCalledTimes(1)
    expect(store.decisionDraft('new')).toBe('retained in memory')
  })
})

describe('local readiness', () => {
  it('drops each expired waiter while a blocked read can still complete', async () => {
    vi.useFakeTimers()
    const db = await import('./canvas-db')
    let finish!: (rows: Awaited<ReturnType<typeof readLocal>>) => void
    const read = vi.spyOn(db, 'readLocal').mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    try {
      const store = canvasStore(canvasHost().client, 'task')
      const first = store.localReady()
      await vi.advanceTimersByTimeAsync(1500)
      const next = store.localReady()
      await vi.advanceTimersByTimeAsync(500)
      await first
      expect(vi.getTimerCount()).toBe(1)
      finish([])
      await next
      expect(vi.getTimerCount()).toBe(0)
      expect(read).toHaveBeenCalledTimes(1)
    } finally { read.mockRestore() }
  })
})

it('hydrates a scoped canvas while live listing waits, without using cached content to settle a decision', async () => {
  const local = new Map<string, unknown>()
  Object.assign((globalThis as any).atelierView, {
    readConfirmed: async (key: unknown) => local.get(JSON.stringify(key)),
    saveConfirmed: async (key: unknown, value: unknown) => { local.set(JSON.stringify(key), value) }
  })
  const first = await opened(withThread())
  const held = gate()
  first.hold.set('canvas.list', held.promise)
  const second = new CanvasStore(first.client, 'task')
  second.open('c1')
  await waitFor(() => expect(second.get().previews?.c1?.canvas.id).toBe('c1'))
  expect(second.get().list?.canvases[0].id).toBe('c1')
  expect(second.upToDate('c1')).toBe(false)
  expect(second.get().host).toBe('unknown')
  held.release()
  await second.reread()
  expect(second.upToDate('c1')).toBe(true)
  expect(second.get().previews?.c1).toBeUndefined()
})
