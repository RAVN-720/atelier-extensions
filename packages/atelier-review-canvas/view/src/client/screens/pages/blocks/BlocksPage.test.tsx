import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { canvasStore, resetCanvasStoresForTests } from '../../../canvas/canvas-store'
import { TaskPage } from '../TaskPage'
import { FIXTURE_PAGES } from './blocks-fixtures'
import { blocksDaemon } from './blocks-mock'

let width = 1000
beforeEach(() => {
  width = 1000
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: 0, width, height: 0, toJSON() {} }) as DOMRect)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // jsdom has no PointerEvent: without it the pointer events carry no coordinates.
  if (!('PointerEvent' in window)) vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; pointerType: string
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? 'mouse' }
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetCanvasStoresForTests() })

function mount(key: string, at = 1000, daemon = blocksDaemon(FIXTURE_PAGES)) {
  width = at
  const store = canvasStore(daemon.client, 'task')
  function Page() {
    const state = useSyncExternalStore(store.subscribe, store.get)
    const page = state.list?.canvases.find(entry => entry.id === daemon.canvasId(key))
    return page ? <TaskPage store={store} page={page} shown onFile={() => {}}/> : null
  }
  void store.refresh()
  const view = render(<Page/>)
  const edits = () => daemon.calls.filter(call => call.path === 'taskPage.edit')
  return { daemon, store, view, edits, lastEdit: () => edits().at(-1)?.input }
}
const page = () => document.querySelector('.bk-page') as HTMLElement
const types = () => [...document.querySelectorAll('.bk-block')].map(block => block.getAttribute('data-type'))

describe('blocks page', () => {
  it('renders every block type from the fixtures, each with its own view', async () => {
    const seen = new Set<string | null>()
    for (const fixture of FIXTURE_PAGES) {
      if (fixture.key === 'slides') continue
      const { view } = mount(fixture.key)
      await waitFor(() => expect(page()).toBeTruthy())
      for (const type of types()) seen.add(type)
      view.unmount(); resetCanvasStoresForTests()
    }
    expect([...seen].sort()).toEqual(['annotated', 'ask', 'bars', 'callout', 'checklist', 'code', 'compare', 'delta', 'diagram', 'ext', 'facts', 'gallery', 'heading', 'kanban',
      'line', 'links', 'list', 'metrics', 'options', 'questions', 'quote', 'share', 'stepper', 'table', 'text', 'timeline'].sort())
  })

  it('shows each block\'s content: marks with words, status pills, the recommended option, delta direction and verdict, links only for http(s)', async () => {
    mount('longform')
    await waitFor(() => expect(page()).toBeTruthy())
    expect(screen.getByRole('heading', { name: '流程圖畫法比較', level: 2 })).toBeVisible()
    expect(screen.getByRole('complementary', { name: '結論' })).toHaveTextContent('用 C 自繪')
    expect(screen.getByRole('complementary', { name: '注意' })).toBeVisible()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('B D2△部分△手改直角△部分✕否')
    expect(screen.getByText('建議', { selector: '.bk-badge' }).closest('li')).toHaveTextContent(/C.自繪/)
    expect(screen.getByRole('link', { name: /feat\/task-pages/ })).toHaveAttribute('href', 'https://github.com/example/atelier/commit/f6a04489')
    const links = document.querySelector('.bk-links') as HTMLElement
    expect(within(links).getAllByRole('link')).toHaveLength(1)
    expect(within(links).getByText('docs/task-pages.md')).toBeVisible()
    expect(screen.getByText('由 demo 擴充畫的積木')).toBeVisible()
    cleanup(); resetCanvasStoresForTests()
    mount('dashboard')
    await waitFor(() => expect(page()).toBeTruthy())
    expect(screen.getByLabelText('提問率')).toHaveTextContent('上升提問率 +109%較差')
    expect(screen.getByText('失敗')).toHaveAttribute('data-status', 'fail')
    expect(screen.getByRole('img', { name: '新寫法 21' })).toBeTruthy()
    expect(screen.getByRole('img', { name: /^每日完成與退回：完成任務、退回、新開/ })).toBeTruthy()
    expect(screen.getByText('等你決定').closest('li')).toHaveAttribute('aria-current', 'step')
  })

  it('names the layout in the page bar', async () => {
    mount('dashboard')
    expect(await screen.findByText('版面 · 儀表')).toBeVisible()
    expect(screen.getByText(/規格 · 第 3 版/)).toBeVisible()
  })
})

describe('layouts switch at the page width', () => {
  it('long form: a table of contents from 960 px; a click scrolls to the section', async () => {
    mount('longform', 1000)
    const toc = await screen.findByRole('navigation', { name: '目錄' })
    const scroll = vi.fn()
    document.getElementById(`bk-${'p-longform'}-s2`)!.scrollIntoView = scroll
    fireEvent.click(within(toc).getByRole('button', { name: '限制' }))
    expect(scroll).toHaveBeenCalled()
    expect(within(toc).getByRole('button', { name: '限制' })).toHaveAttribute('aria-current', 'location')
    cleanup(); resetCanvasStoresForTests()
    mount('longform', 900)
    await waitFor(() => expect(page()).toBeTruthy())
    expect(screen.queryByRole('navigation', { name: '目錄' })).toBeNull()
  })

  it('dashboard: block spans from 700 px, full width below', async () => {
    mount('dashboard', 900)
    await waitFor(() => expect(page()).toHaveAttribute('data-size', 'mid'))
    expect((document.querySelector('.bk-block[data-type="delta"]') as HTMLElement).style.gridColumn).toBe('span 8')
    cleanup(); resetCanvasStoresForTests()
    mount('dashboard', 600)
    await waitFor(() => expect(page()).toHaveAttribute('data-size', 'narrow'))
  })

  it('columns: one aligned grid from 700 px, a card per column below', async () => {
    mount('columns', 900)
    const grid = await screen.findByRole('table')
    expect(within(grid).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['', 'A　Mermaid', 'C　自繪', 'E　草圖'])
    expect(within(grid).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['泳道流程', 'agent 寫', '限制', '強項'])
    cleanup(); resetCanvasStoresForTests()
    mount('columns', 600)
    await waitFor(() => expect(page()).toBeTruthy())
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('region', { name: 'C　自繪' })).toHaveTextContent('排版引擎沒有泳道概念')
  })

  it('slides: one section at a time, buttons, thumbnails, arrow keys only on the slide area, and 全螢幕 on the same slide', async () => {
    mount('slides', 900)
    const area = await screen.findByRole('region', { name: '流程圖畫法比較（1 / 5）' })
    fireEvent.click(screen.getByRole('button', { name: '下一張' }))
    expect(screen.getByRole('region', { name: 'C　Atelier 自繪（2 / 5）' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.getByRole('region', { name: /（2 \/ 5）/ })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('region', { name: /（2 \/ 5）/ }), { key: 'ArrowRight' })
    expect(screen.getByRole('region', { name: '數字（3 / 5）' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '第 5 張：建議' }))
    expect(screen.getByRole('button', { name: '下一張' })).toBeDisabled()
    expect(area.isConnected).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '全螢幕' }))
    const dialog = screen.getByRole('dialog', { name: '簡報：選定畫法' })
    expect(within(dialog).getByRole('region', { name: '建議（5 / 5）' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '關閉全螢幕' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('diagram: view-only below 700 px', async () => {
    mount('diagram', 600)
    await screen.findByRole('region', { name: '交付物頁面怎麼產生' })
    expect(screen.queryByRole('toolbar', { name: '工具' })).toBeNull()
    expect(screen.queryByRole('button', { name: '復原' })).toBeNull()
  })
})

describe('answers on the page', () => {
  it('a tick shows at once and is saved as a check edit on the page\'s revision', async () => {
    const { lastEdit } = mount('longform')
    const box = await screen.findByRole('checkbox', { name: '在流程圖頁拖一次，看手感' })
    fireEvent.click(box)
    expect(box).toBeChecked()
    await waitFor(() => expect(lastEdit()).toEqual({ canvasId: 'p-longform', baseRev: 3, blockId: 'todo', op: { kind: 'check', itemId: 'i2', checked: true } }))
    await waitFor(() => expect(screen.getByText(/第 4 版/)).toBeVisible())
    expect(box).toBeChecked()
  })

  it('a refused tick goes back and says why', async () => {
    const { daemon } = mount('longform')
    daemon.hooks.before = path => path === 'taskPage.edit' ? { ok: false, error: '頁面已關閉' } : undefined
    const box = await screen.findByRole('checkbox', { name: '選一種畫法' })
    fireEvent.click(box)
    expect(await screen.findByRole('alert')).toHaveTextContent('頁面已關閉')
    expect(box).not.toBeChecked()
  })

  it('a choice answers the question; another choice replaces it', async () => {
    const { daemon } = mount('longform')
    const choice = await screen.findByRole('button', { name: /C＋E：定案前草圖/ })
    fireEvent.click(choice)
    expect(choice).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.answer')?.input).toEqual({ canvasId: 'p-longform', blockId: 'pick', choiceId: 'ce', seen: { question: '流程圖用哪一種畫法？', label: 'C＋E：定案前草圖，定案後正式' } }))
    fireEvent.click(screen.getByRole('button', { name: /A Mermaid，先求快/ }))
    expect(choice).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(daemon.doc('longform').layout === 'longform' && JSON.stringify(daemon.doc('longform'))).toContain('"answer":"a"'))
    expect(screen.getByRole('button', { name: /A Mermaid，先求快/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('diagram editor', () => {
  const stage = () => document.querySelector('.bk-dg-stage') as HTMLElement
  const node = (id: string) => document.querySelector(`[data-node="${id}"]`) as HTMLElement
  const pointer = (element: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) =>
    fireEvent[type](element, { pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerUp' ? 0 : 1, clientX: x, clientY: y })
  // The view starts at (32, 32) at scale 1 in the test (no stage height to fit into).
  const screenOf = (id: string) => { const left = parseFloat(node(id).style.left), top = parseFloat(node(id).style.top); return { x: left + 32 + 10, y: top + 32 + 10 } }
  const diagramOf = (input: any) => input.op as { kind: 'diagram'; nodes: { id: string; label: string; shape: string; x: number; y: number }[]; edges: { id?: string; from: string; to: string; label?: string }[] }

  async function editor() {
    const mounted = mount('diagram', 1000)
    await screen.findByRole('toolbar', { name: '工具' })
    return mounted
  }

  it('drags a step with 8 px snap and saves the whole diagram on release', async () => {
    const { lastEdit } = await editor()
    const from = screenOf('n7'), was = { x: parseFloat(node('n7').style.left), y: parseFloat(node('n7').style.top) }
    pointer(node('n7'), 'pointerDown', from.x, from.y)
    pointer(stage(), 'pointerMove', from.x + 50, from.y + 21)
    expect(node('n7').style.left).toBe(`${was.x + 48}px`)
    pointer(stage(), 'pointerUp', from.x + 50, from.y + 21)
    await waitFor(() => expect(lastEdit()).toBeTruthy())
    const sent = diagramOf(lastEdit())
    expect(lastEdit()).toMatchObject({ canvasId: 'p-diagram', baseRev: 3, blockId: 'flow' })
    expect(sent.nodes.find(entry => entry.id === 'n7')).toMatchObject({ x: was.x + 48, y: was.y + 24 })
    expect(sent.nodes).toHaveLength(10)
    expect(screen.getByText('你改了 1 處')).toBeVisible()
  })

  it('adds a step with a shape tool, names it, connects it, and undoes', async () => {
    const { lastEdit, edits } = await editor()
    fireEvent.click(screen.getByRole('button', { name: '菱形' }))
    pointer(stage(), 'pointerDown', 600, 500)
    pointer(stage(), 'pointerUp', 600, 500)
    expect(screen.getByRole('button', { name: '選取' })).toHaveAttribute('aria-pressed', 'true')
    const field = screen.getByLabelText('文字')
    fireEvent.change(field, { target: { value: '人工驗收？' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.find(entry => entry.label === '人工驗收？')).toMatchObject({ shape: 'diamond' }))
    const added = diagramOf(lastEdit()).nodes.find(entry => entry.label === '人工驗收？')!
    fireEvent.click(screen.getByRole('button', { name: '連線' }))
    pointer(node('n5'), 'pointerDown', screenOf('n5').x, screenOf('n5').y)
    expect(screen.getByRole('status')).toHaveTextContent('點終點')
    pointer(node(added.id), 'pointerDown', screenOf(added.id).x, screenOf(added.id).y)
    await waitFor(() => expect(diagramOf(lastEdit()).edges).toContainEqual(expect.objectContaining({ from: 'n5', to: added.id })))
    expect(screen.getByText('你改了 3 處')).toBeVisible()
    const saves = edits().length
    fireEvent.click(screen.getByRole('button', { name: '復原' }))
    await waitFor(() => expect(edits().length).toBe(saves + 1))
    expect(diagramOf(lastEdit()).edges.some(edge => edge.to === added.id)).toBe(false)
    expect(screen.getByText('你改了 2 處')).toBeVisible()
  })

  it('renames, changes the shape, edits a connection\'s words and deletes a step with its connections', async () => {
    const { lastEdit } = await editor()
    pointer(node('n8'), 'pointerDown', screenOf('n8').x, screenOf('n8').y)
    pointer(stage(), 'pointerUp', screenOf('n8').x, screenOf('n8').y)
    const panel = screen.getByRole('complementary', { name: '屬性' })
    const field = within(panel).getByLabelText('文字')
    fireEvent.change(field, { target: { value: '要退回？' } })
    fireEvent.blur(field)
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.find(entry => entry.id === 'n8')?.label).toBe('要退回？'))
    fireEvent.click(within(panel).getByRole('button', { name: '方框' }))
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.find(entry => entry.id === 'n8')?.shape).toBe('box'))
    expect(within(panel).getByText('連線 · 3')).toBeVisible()
    fireEvent.click(within(panel).getByRole('button', { name: '刪除連線：要退回？ → 完成' }))
    await waitFor(() => expect(diagramOf(lastEdit()).edges.some(edge => edge.id === 'e11')).toBe(false))
    fireEvent.click(within(panel).getByRole('button', { name: '刪除步驟' }))
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.some(entry => entry.id === 'n8')).toBe(false))
    expect(diagramOf(lastEdit()).edges.some(edge => edge.from === 'n8' || edge.to === 'n8')).toBe(false)
    // An edge selected from its label chip: its words.
    fireEvent.pointerDown(document.querySelector('.bk-dg-label[data-edge="e4"]')!, { pointerId: 2, button: 0 })
    const words = screen.getByLabelText('條件文字')
    fireEvent.change(words, { target: { value: '相符' } })
    fireEvent.keyDown(words, { key: 'Enter' })
    await waitFor(() => expect(diagramOf(lastEdit()).edges.find(edge => edge.id === 'e4')?.label).toBe('相符'))
  })

  it('on a newer version written meanwhile, reads it and replays the edits, naming the ones it cannot', async () => {
    const { daemon, edits, lastEdit } = await editor()
    // The agent removes 留言給 agent while the person still sees it.
    daemon.agentWrite('diagram', doc => {
      const block = doc.layout !== 'columns' ? doc.sections[0].blocks[0] : null
      if (block?.type !== 'diagram') return
      block.nodes = block.nodes.filter(entry => entry.id !== 'n9')
      block.edges = block.edges.filter(edge => edge.from !== 'n9' && edge.to !== 'n9')
    })
    pointer(node('n7'), 'pointerDown', screenOf('n7').x, screenOf('n7').y)
    pointer(stage(), 'pointerUp', screenOf('n7').x, screenOf('n7').y)
    const field = screen.getByLabelText('文字')
    fireEvent.change(field, { target: { value: 'Ray 看頁面' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    pointer(node('n9'), 'pointerDown', screenOf('n9').x, screenOf('n9').y)
    pointer(stage(), 'pointerMove', screenOf('n9').x + 80, screenOf('n9').y)
    pointer(stage(), 'pointerUp', screenOf('n9').x + 80, screenOf('n9').y)
    await waitFor(() => expect(screen.getByText('「留言給 agent」在新版已不存在，這改動沒有套上。')).toBeVisible())
    await waitFor(() => expect(lastEdit()?.baseRev).toBe(4))
    expect(edits()[0].input.baseRev).toBe(3)
    const sent = diagramOf(lastEdit())
    expect(sent.nodes.find(entry => entry.id === 'n7')?.label).toBe('Ray 看頁面')
    expect(sent.nodes.some(entry => entry.id === 'n9')).toBe(false)
    await waitFor(() => expect(daemon.rev('diagram')).toBe(5))
    expect(node('n9')).toBeNull()
  })

  it('交給 agent sends the edits since the revision the person started from, then says so', async () => {
    const { daemon } = await editor()
    pointer(node('n2'), 'pointerDown', screenOf('n2').x, screenOf('n2').y)
    pointer(stage(), 'pointerMove', screenOf('n2').x, screenOf('n2').y + 40)
    pointer(stage(), 'pointerUp', screenOf('n2').x, screenOf('n2').y + 40)
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.sendEdits')?.input).toEqual({ canvasId: 'p-diagram', blockId: 'flow' }))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
    expect(screen.queryByRole('button', { name: '交給 agent' })).toBeNull()
  })

  it('deletes the selection with the Delete key and undoes with ⌘Z on the stage', async () => {
    const { lastEdit } = await editor()
    pointer(node('n6'), 'pointerDown', screenOf('n6').x, screenOf('n6').y)
    pointer(stage(), 'pointerUp', screenOf('n6').x, screenOf('n6').y)
    fireEvent.keyDown(stage(), { key: 'Delete' })
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.some(entry => entry.id === 'n6')).toBe(false))
    act(() => { fireEvent.keyDown(stage(), { key: 'z', metaKey: true }) })
    await waitFor(() => expect(diagramOf(lastEdit()).nodes.some(entry => entry.id === 'n6')).toBe(true))
    expect(diagramOf(lastEdit()).edges.filter(edge => edge.from === 'n6' || edge.to === 'n6')).toHaveLength(2)
  })
})

describe('review fixes: revisions, answers, handover, limits, refusals', () => {
  const stage = () => document.querySelector('.bk-dg-stage') as HTMLElement
  const node = (id: string) => document.querySelector(`[data-node="${id}"]`) as HTMLElement
  const pointer = (element: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) =>
    fireEvent[type](element, { pointerId: 1, pointerType: 'mouse', button: 0, buttons: type === 'pointerUp' ? 0 : 1, clientX: x, clientY: y })
  const screenOf = (id: string) => { const left = parseFloat(node(id).style.left), top = parseFloat(node(id).style.top); return { x: left + 32 + 10, y: top + 32 + 10 } }
  const drag = (id: string, dx: number, dy: number) => {
    const from = screenOf(id)
    pointer(node(id), 'pointerDown', from.x, from.y)
    pointer(stage(), 'pointerMove', from.x + dx, from.y + dy)
    pointer(stage(), 'pointerUp', from.x + dx, from.y + dy)
  }
  const diagramOf = (input: any) => input.op as { nodes: { id: string; label: string }[]; edges: { id?: string; from: string; to: string }[] }
  const diagramEdits = (daemon: ReturnType<typeof blocksDaemon>) => daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'diagram')
  const flow = (doc: any) => doc.sections[0].blocks[0]

  it('a tick the host already had (wrote: false) does not move the diagram past the agent\'s newer version', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    mount('diagram', 1000, daemon)
    await screen.findByRole('toolbar', { name: '工具' })
    // The device reads rev 3. The agent then writes rev 4: a new step, and item a ticked.
    daemon.agentWrite('diagram', doc => {
      flow(doc).nodes.push({ id: 'n-agent', label: '人工驗收', shape: 'box', x: 0, y: 480 })
      const checks = (doc as any).sections[0].blocks[1]
      checks.items[0].checked = true
    })
    fireEvent.click(screen.getByRole('checkbox', { name: '看過流程圖' }))
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.edit')?.input).toMatchObject({ baseRev: 3, op: { kind: 'check', itemId: 'a', checked: true } }))
    // The host answered `wrote: false, rev: 4`; the read that follows brings the agent's step in.
    await waitFor(() => expect(node('n-agent')).toBeTruthy())
    drag('n7', 48, 0)
    await waitFor(() => expect(diagramEdits(daemon)).toHaveLength(1))
    const sent = diagramEdits(daemon)[0].input
    expect(sent.baseRev).toBe(4)
    expect(diagramOf(sent).nodes.map(entry => entry.id)).toContain('n-agent')
    await waitFor(() => expect(daemon.rev('diagram')).toBe(5))
    expect(flow(daemon.doc('diagram')).nodes.map((entry: any) => entry.id)).toContain('n-agent')
  })

  it('an answer whose message was not posted says so, and the chosen choice or 再試一次 asks again', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    daemon.answerPosts.push(false, false)
    mount('longform', 1000, daemon)
    const choice = await screen.findByRole('button', { name: /C 自繪，正式頁面用/ })
    fireEvent.click(choice)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('回答已記下，對話裡的訊息沒有送出。')
    expect(choice).toHaveAttribute('aria-pressed', 'true')
    const answers = () => daemon.calls.filter(call => call.path === 'taskPage.answer')
    fireEvent.click(choice)
    await waitFor(() => expect(answers()).toHaveLength(2))
    expect(answers()[1].input).toEqual(answers()[0].input)
    expect(answers()[1].key).not.toBe(answers()[0].key)
    await screen.findByRole('alert')
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(answers()).toHaveLength(3))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    // Posted now: the chosen choice is just chosen.
    fireEvent.click(choice)
    expect(answers()).toHaveLength(3)
  })

  it('a refused answer goes back and offers 再試一次', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    let refuse = true
    daemon.hooks.before = path => path === 'taskPage.answer' && refuse ? { ok: false, error: '問題已關閉' } : undefined
    mount('longform', 1000, daemon)
    const choice = await screen.findByRole('button', { name: /A Mermaid，先求快/ })
    fireEvent.click(choice)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('問題已關閉')
    expect(choice).toHaveAttribute('aria-pressed', 'false')
    refuse = false
    fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(JSON.stringify(daemon.doc('longform'))).toContain('"answer":"a"'))
    expect(choice).toHaveAttribute('aria-pressed', 'true')
  })

  it('an answer to a question that changed is not recorded; the new question shows', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    mount('longform', 1000, daemon)
    await screen.findByRole('button', { name: /C 自繪，正式頁面用/ })
    daemon.agentWrite('longform', doc => { (doc as any).sections[3].blocks[1].question = '流程圖先用哪一種？' })
    fireEvent.click(screen.getByRole('button', { name: /C 自繪，正式頁面用/ }))
    expect(await screen.findByText('流程圖先用哪一種？')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('問題已更新')
    expect(screen.queryAllByRole('button', { pressed: true }).filter(button => button.closest('.bk-ask'))).toHaveLength(0)
    expect(JSON.stringify(daemon.doc('longform'))).not.toContain('"answer"')
  })

  it('交給 agent comes back after a reload from the host\'s count, and an undo after a handover is a change again', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    mount('diagram', 1000, daemon)
    await screen.findByRole('toolbar', { name: '工具' })
    drag('n7', 48, 0)
    await waitFor(() => expect(daemon.rev('diagram')).toBe(4))
    // Reload: a new store on the same host. Nothing local, the host counts one revision not handed over.
    cleanup(); resetCanvasStoresForTests()
    mount('diagram', 1000, daemon)
    expect(await screen.findByText('你改了 1 處')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
    expect(daemon.calls.filter(call => call.path === 'taskPage.sendEdits').map(call => call.input)).toEqual([{ canvasId: 'p-diagram', blockId: 'flow' }])
    // A change, handed over, then undone: the undo is a change to hand over.
    drag('n6', 48, 0)
    await screen.findByText('你改了 1 處')
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    await screen.findByText('已交給 agent')
    fireEvent.click(screen.getByRole('button', { name: '復原' }))
    expect(await screen.findByText('你改了 1 處')).toBeVisible()
    // Undoing a change not handed over takes it back.
    drag('n2', 0, 48)
    expect(await screen.findByText('你改了 2 處')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '復原' }))
    expect(await screen.findByText('你改了 1 處')).toBeVisible()
  })

  it('stops adding steps at 200 and connections at 400', async () => {
    const nodes = Array.from({ length: 200 }, (_, index) => ({ id: `n${index}`, label: `步驟 ${index}`, shape: 'box' as const, x: (index % 20) * 200, y: Math.floor(index / 20) * 100 }))
    const edges = Array.from({ length: 400 }, (_, index) => ({ id: `e${index}`, from: `n${index % 200}`, to: `n${(index % 200 + 1 + Math.floor(index / 200)) % 200}` }))
    const daemon = blocksDaemon([{ key: 'big', title: '大流程圖', doc: { layout: 'longform', sections: [{ blocks: [{ id: 'flow', type: 'diagram', nodes, edges }] }] } }])
    mount('big', 1000, daemon)
    await screen.findByRole('toolbar', { name: '工具' })
    for (const name of ['方框', '菱形', '圓角']) expect(screen.getByRole('button', { name })).toBeDisabled()
    expect(screen.getByText(/最多 200 個步驟/)).toBeVisible()
    expect(screen.getByRole('button', { name: '連線' })).toBeDisabled()
    expect(screen.getByText('最多 200 個步驟，最多 400 條連線')).toBeVisible()
  })

  it('a diagram save the host refuses is dropped and the diagram goes back to what was saved, never sent again', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    let refuse = true
    daemon.hooks.before = (path, input) => path === 'taskPage.edit' && input.op.kind === 'diagram' && refuse ? { ok: false, error: '流程圖太大' } : undefined
    mount('diagram', 1000, daemon)
    await screen.findByRole('toolbar', { name: '工具' })
    const was = node('n7').style.left
    drag('n7', 48, 0)
    expect(await screen.findByText('主機沒有收下最近的改動（流程圖太大），已回到上次存下的樣子。')).toBeVisible()
    expect(node('n7').style.left).toBe(was)
    expect(screen.queryByText(/你改了/)).toBeNull()
    expect(diagramEdits(daemon)).toHaveLength(1)
    refuse = false
    drag('n6', 48, 0)
    await waitFor(() => expect(diagramEdits(daemon)).toHaveLength(2))
    const sent = diagramOf(diagramEdits(daemon)[1].input) as any
    expect(sent.nodes.find((entry: any) => entry.id === 'n7').x).toBe(parseFloat(was))
  })
})
