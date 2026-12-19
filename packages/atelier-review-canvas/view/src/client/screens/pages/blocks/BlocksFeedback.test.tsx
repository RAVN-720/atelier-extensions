import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { canvasStore, resetCanvasStoresForTests } from '../../../canvas/canvas-store'
import { TaskPage } from '../TaskPage'
import { blocksDaemon } from './blocks-mock'
import { SAVE_AFTER_MS } from './page-edits'
import { placeComment, sentenceAt } from './comment-anchors'
import type { BlocksDoc } from '../../../../shared/page-blocks'

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 20, width: 1000, height: 20, toJSON() {} }) as DOMRect)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  if (!('PointerEvent' in window)) vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; pointerType: string
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? 'mouse' }
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetCanvasStoresForTests() })

const TEXT = '第一句話。第二句要改。第三句。'
const DOC = { layout: 'longform', sections: [{ title: '一節', blocks: [
  { type: 'text', markdown: TEXT },
  { type: 'list', items: ['甲 **乙**', '丙'] }
] }] } as unknown as BlocksDoc

function mount(daemon = blocksDaemon([{ key: 'p', title: '長文', doc: structuredClone(DOC) }])) {
  const store = canvasStore(daemon.client, 'task')
  function Page() {
    const state = useSyncExternalStore(store.subscribe, store.get)
    const page = state.list?.canvases.find(entry => entry.id === daemon.canvasId('p'))
    return page ? <TaskPage store={store} page={page} shown onFile={() => {}}/> : null
  }
  void store.refresh()
  render(<Page/>)
  const calls = (path: string) => daemon.calls.filter(call => call.path === path).map(call => call.input)
  return { daemon, store, calls }
}
const field = (path: string) => document.querySelector(`.bk-field[data-path="${path}"]`) as HTMLElement
const textIn = (root: Element) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); return walker.nextNode() as Text }
const release = async (target: Element) => {
  fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10 })
  fireEvent.pointerUp(target, { button: 0, clientX: 10, clientY: 10 })
  await act(() => new Promise(resolve => setTimeout(resolve, 5)))
}
/** Selects [start, end) of the field's first text node and lets go, as a drag would. */
async function select(path: string, start: number, end: number) {
  const node = textIn(field(path)), range = document.createRange()
  range.setStart(node, start); range.setEnd(node, end)
  const selection = document.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  await release(node.parentElement!)
}
/** A click that leaves the caret at `offset` (jsdom has no caret-from-point). */
async function click(path: string, offset: number) {
  const node = textIn(field(path)), range = document.createRange()
  range.setStart(node, offset); range.collapse(true)
  const selection = document.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  await release(node.parentElement!)
}
const rest = (ms = SAVE_AFTER_MS + 200) => act(() => new Promise(resolve => setTimeout(resolve, ms)))
const editor = () => screen.getByRole('textbox', { name: '編輯文字' })
/** Types into the open editor by changing its words, as the browser does, then the input event. */
function type(text: string, composing = false) {
  const node = textIn(editor())
  node.data = text
  fireEvent.input(editor(), { isComposing: composing })
}
async function openEditor() {
  await waitFor(() => expect(field('s0.b0.markdown')).toBeTruthy())
  await click('s0.b0.markdown', 7)
  fireEvent.click(screen.getByRole('button', { name: '編輯這一句' }))
  return editor()
}

describe('telling the agent about the words', () => {
  it('a selection opens 告訴 agent; the comment is anchored to those words in their field', async () => {
    const { calls } = mount()
    await waitFor(() => expect(field('s0.b0.markdown')).toBeTruthy())
    await select('s0.b0.markdown', 5, 8)
    const pop = screen.getByRole('dialog', { name: '告訴 agent 選取的文字要怎麼調整' })
    fireEvent.change(within(pop).getByRole('textbox'), { target: { value: '改成第二段' } })
    fireEvent.click(within(pop).getByRole('button', { name: '送給 agent' }))
    await waitFor(() => expect(calls('taskPage.comment')).toHaveLength(1))
    expect(calls('taskPage.comment')[0]).toEqual({ canvasId: 'p-p', rev: 3, body: '改成第二段', requestId: expect.any(String),
      anchor: { pageId: 'blocks', blockId: 's0.b0.markdown', shape: { kind: 'text', quote: '第二句', prefix: '第一句話。', suffix: '要改。第三句。' } } })
    // The new comment opens where it was made.
    expect(await screen.findByRole('region', { name: '留言 1' })).toHaveTextContent('改成第二段')
    expect(screen.getByRole('button', { name: '留言 1' })).toBeVisible()
  })

  it('a click picks the sentence under it; a selection across two fields keeps to the first', async () => {
    mount()
    await waitFor(() => expect(field('s0.b0.markdown')).toBeTruthy())
    await click('s0.b0.markdown', 7)
    expect(screen.getByRole('dialog', { name: '告訴 agent 這一句要怎麼調整' })).toBeVisible()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    const range = document.createRange()
    range.setStart(textIn(field('s0.b0.markdown')), 11)
    range.setEnd(textIn(field('s0.b1.items.0')), 1)
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
    await release(field('s0.b0.markdown'))
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: '這段' } })
    fireEvent.click(screen.getByRole('button', { name: '送給 agent' }))
    await waitFor(() => expect(screen.getByRole('region', { name: '留言 1' })).toHaveTextContent('第三句。'))
  })

  it('open comments show on the page with their words; a reply and 已解決 go to the host', async () => {
    const daemon = blocksDaemon([{ key: 'p', title: '長文', doc: structuredClone(DOC) }])
    const id = daemon.addThread('p', { pageId: 'blocks', blockId: 's0.b0.markdown', shape: { kind: 'text', quote: '第二句要改', prefix: '第一句話。', suffix: '。第三句。' } }, '這句太長', ['改短了'])
    const { calls } = mount(daemon)
    fireEvent.click(await screen.findByRole('button', { name: '留言 1' }))
    const list = screen.getByRole('region', { name: '留言' })
    expect(list).toHaveTextContent('第二句要改')
    fireEvent.click(within(list).getByRole('button', { name: /這句太長/ }))
    const thread = screen.getByRole('region', { name: '留言 1' })
    expect(thread).toHaveTextContent('這句太長')
    expect(thread).toHaveTextContent('規格')
    expect(thread).toHaveTextContent('改短了')
    fireEvent.change(within(thread).getByRole('textbox', { name: '回覆留言 1' }), { target: { value: '好' } })
    fireEvent.click(within(thread).getByRole('button', { name: '送出回覆' }))
    await waitFor(() => expect(calls('taskPage.comment')).toEqual([{ canvasId: 'p-p', rev: 3, threadId: id, body: '好', requestId: expect.any(String) }]))
    expect(await within(screen.getByRole('region', { name: '留言 1' })).findByText('好')).toBeVisible()
    fireEvent.click(within(screen.getByRole('region', { name: '留言 1' })).getByRole('button', { name: '已解決' }))
    await waitFor(() => expect(calls('canvas.removeThread')).toEqual([{ threadId: id }]))
    await waitFor(() => expect(screen.getByRole('button', { name: '留言' })).toBeVisible())
  })

  it('a comment kept but not posted says so and offers 再送一次 with the same request', async () => {
    const daemon = blocksDaemon([{ key: 'p', title: '長文', doc: structuredClone(DOC) }])
    daemon.commentPosts.push(false)
    const { calls } = mount(daemon)
    await waitFor(() => expect(field('s0.b0.markdown')).toBeTruthy())
    await select('s0.b0.markdown', 0, 4)
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'), { target: { value: '刪掉' } })
    fireEvent.click(screen.getByRole('button', { name: '送給 agent' }))
    expect(await screen.findByText('沒有送進對話')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '再送一次' }))
    await waitFor(() => expect(calls('taskPage.comment')).toHaveLength(2))
    expect(calls('taskPage.comment')[1].requestId).toBe(calls('taskPage.comment')[0].requestId)
  })
})

describe('editing the words in place', () => {
  it('編輯 opens the field where it is; the change is saved as a text edit with before and after', async () => {
    const { calls } = mount()
    const box = await openEditor()
    expect(box).toHaveTextContent(TEXT)
    type('第一句話。第二句改好了。第三句。')
    await rest()
    expect(calls('taskPage.edit')).toEqual([{ canvasId: 'p-p', baseRev: 3, op: { kind: 'text', path: 's0.b0.markdown', before: TEXT, after: '第一句話。第二句改好了。第三句。' } }])
    // Still editing: the box keeps the person's words and caret.
    expect(editor()).toHaveTextContent('第二句改好了')
    fireEvent.blur(editor())
    expect(await screen.findByText('第一句話。第二句改好了。第三句。')).toBeVisible()
    expect(screen.queryByRole('textbox', { name: '編輯文字' })).toBeNull()
  })

  it('a field the agent changed meanwhile keeps the person\'s words and asks which stay', async () => {
    const { daemon, calls } = mount()
    await openEditor()
    daemon.agentWrite('p', doc => { (doc as { sections: { blocks: { markdown: string }[] }[] }).sections[0].blocks[0].markdown = '代理改的。' })
    type('我的字。')
    await rest()
    expect(await screen.findByText('這一段剛被改過，你寫的還在這裡。')).toBeVisible()
    expect(editor()).toHaveTextContent('我的字。')
    fireEvent.click(screen.getByRole('button', { name: '用我的' }))
    await waitFor(() => expect(calls('taskPage.edit').at(-1)).toMatchObject({ canvasId: 'p-p', op: { kind: 'text', path: 's0.b0.markdown', before: '代理改的。', after: '我的字。' } }))
    await waitFor(() => expect((daemon.doc('p') as { sections: { blocks: { markdown?: string }[] }[] }).sections[0].blocks[0].markdown).toBe('我的字。'))
    await waitFor(() => expect(screen.queryByText('這一段剛被改過，你寫的還在這裡。')).toBeNull())
  })

  it('用新的 takes the agent\'s words', async () => {
    const { daemon, calls } = mount()
    await openEditor()
    daemon.agentWrite('p', doc => { (doc as { sections: { blocks: { markdown: string }[] }[] }).sections[0].blocks[0].markdown = '代理改的。' })
    type('我的字。')
    fireEvent.blur(editor())
    fireEvent.click(await screen.findByRole('button', { name: '用新的' }))
    expect(await screen.findByText('代理改的。')).toBeVisible()
    expect(calls('taskPage.edit')).toHaveLength(1)
  })

  it('an input method\'s composition is never saved half-way, and Enter while composing does not close the field', async () => {
    const { calls } = mount()
    await openEditor()
    fireEvent.compositionStart(editor())
    type('第一句話。第二句ㄍ', true)
    fireEvent.keyDown(editor(), { key: 'Enter', isComposing: true })
    await rest()
    expect(calls('taskPage.edit')).toEqual([])
    type('第一句話。第二句改。', true)
    fireEvent.compositionEnd(editor())
    expect(editor()).toBeVisible()
    await rest()
    expect(calls('taskPage.edit').map(edit => edit.op.after)).toEqual(['第一句話。第二句改。'])
  })

  it('Enter ends a one-line field and saves at once', async () => {
    const { calls } = mount()
    await waitFor(() => expect(field('s0.title')).toBeTruthy())
    await click('s0.title', 1)
    fireEvent.click(screen.getByRole('button', { name: '編輯這一句' }))
    type('新的一節')
    fireEvent.keyDown(editor(), { key: 'Enter' })
    await waitFor(() => expect(calls('taskPage.edit')).toEqual([{ canvasId: 'p-p', baseRev: 3, op: { kind: 'text', path: 's0.title', before: '一節', after: '新的一節' } }]))
  })

  it('words typed into a field the agent removed meanwhile stay at the top of the page until 捨棄', async () => {
    const { daemon } = mount()
    await openEditor()
    daemon.agentWrite('p', doc => { (doc as { sections: { blocks: unknown[] }[] }).sections[0].blocks.splice(0, 2, { type: 'callout', tone: 'info', text: '換掉了' }) })
    type('我還在寫。')
    fireEvent.blur(editor())
    const lost = await screen.findByText('這一段已經不在頁面上了，你寫的還在這裡：')
    expect(lost.parentElement).toHaveTextContent('我還在寫。')
    fireEvent.click(within(lost.parentElement!).getByRole('button', { name: '捨棄' }))
    expect(screen.queryByText('我還在寫。')).toBeNull()
  })

  it('交給 agent follows the text saved here, and after a reload the host\'s count', async () => {
    const daemon = blocksDaemon([{ key: 'p', title: '長文', doc: structuredClone(DOC) }])
    mount(daemon)
    await openEditor()
    expect(screen.queryByRole('button', { name: '交給 agent' })).toBeNull()
    type('改過。')
    fireEvent.blur(editor())
    expect(await screen.findByText('你改了 1 處文字')).toBeVisible()
    cleanup(); resetCanvasStoresForTests()
    mount(daemon)
    expect(await screen.findByText('你改了 1 處文字')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
    expect(daemon.calls.filter(call => call.path === 'taskPage.sendEdits').map(call => call.input)).toEqual([{ canvasId: 'p-p' }])
    expect(screen.queryByRole('button', { name: '交給 agent' })).toBeNull()
  })
})

describe('comment anchors', () => {
  it('a caret after the last mark is in the last sentence', () => {
    expect(sentenceAt(TEXT, TEXT.length)).toEqual({ start: 11, end: 15 })
    expect(sentenceAt(TEXT, 7)).toEqual({ start: 5, end: 11 })
  })

  it('words that fit their surroundings better in another field win over the field they were made on (blocks moved)', () => {
    const anchor = { pageId: 'blocks', blockId: 's0.b1.markdown', shape: { kind: 'text' as const, quote: '改', prefix: '第二句要', suffix: '。第三句。' } }
    const fields = [{ path: 's0.b1.markdown', block: 's0.b1', text: '新插入的一段，要改。' }, { path: 's0.b2.markdown', block: 's0.b2', text: TEXT }]
    expect(placeComment(anchor, fields, new Set())).toMatchObject({ kind: 'text', path: 's0.b2.markdown', start: 9, end: 10 })
    expect(placeComment(anchor, fields.slice(0, 1), new Set())).toMatchObject({ kind: 'text', path: 's0.b1.markdown' })
  })
})
