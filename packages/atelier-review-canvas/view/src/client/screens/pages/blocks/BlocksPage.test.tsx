import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import { canvasStore, resetCanvasStoresForTests } from '../../../canvas/canvas-store'
import { TaskPage } from '../TaskPage'
import { DRAWIO_XML, FIXTURE_PAGES } from './blocks-fixtures'
import { blocksDaemon } from './blocks-mock'
import { setMediaOpener, type MediaRequest } from './media'
import { PageEdits, SAVE_AFTER_MS } from './page-edits'
import { boards, type FakeElement } from '../../../../../excalidraw-fake'
import { fakeDrawio } from '../../../../../drawio-fake'
import { setDrawioUrl } from './drawio-url'
import { normalizeDrawio, parseDrawio } from '../../../../shared/drawio-xml'
import { deflateRawSync } from 'node:zlib'
import { createViewDrafts, readViewDrafts } from '@atelier-host/src/client/extension-view-drafts'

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
  it('renders inline Markdown in cells, cards and leads, and widens blocks of three or more columns', async () => {
    const doc = { layout: 'longform', sections: [{ title: '一節', blocks: [
      { type: 'heading', text: '標題', lead: 'Uses `scorer_version` **now**' },
      { type: 'table', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }], rows: [{ cells: { a: '`evals/run.py`', b: { text: '**bold**', status: 'pass' }, c: '# not a heading\n1. kept\n---' } }] },
      { type: 'table', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], rows: [{ cells: { a: 'x', b: 'y' } }] },
      { type: 'options', items: [{ title: '`A`', pros: ['*fast*'], cons: [] }, { title: 'B', pros: [], cons: ['slow'] }] },
      { type: 'kanban', columns: [{ title: 'K', cards: ['`card`'] }] }
    ] }] }
    mount('inline', 1000, blocksDaemon([{ key: 'inline', title: '行內', doc: doc as never }]))
    await waitFor(() => expect(page()).toBeTruthy())
    const [wide, narrow] = [...document.querySelectorAll('.bk-block[data-type="table"]')]
    expect(wide.querySelector('code')).toHaveTextContent('evals/run.py')
    expect(wide.querySelector('strong')).toHaveTextContent('bold')
    expect(wide).toHaveTextContent('# not a heading 1. kept ---')
    expect(wide.querySelector('ol, hr')).toBeNull()
    expect(wide.querySelector('h1')).toBeNull()
    expect(wide).toHaveAttribute('data-wide')
    expect(narrow).not.toHaveAttribute('data-wide')
    expect(document.querySelector('.bk-heading p code')).toHaveTextContent('scorer_version')
    expect(document.querySelector('.bk-options h3 code')).toHaveTextContent('A')
    expect(document.querySelector('.bk-options em')).toHaveTextContent('fast')
    expect(document.querySelector('.bk-kanban li code')).toHaveTextContent('card')
    expect(document.querySelector('.bk-page')).toHaveClass('rich-markdown')
  })

  it('renders every block type from the fixtures, each with its own view', async () => {
    const seen = new Set<string | null>()
    for (const fixture of FIXTURE_PAGES) {
      if (fixture.key === 'slides') continue
      const { view } = mount(fixture.key)
      await waitFor(() => expect(page()).toBeTruthy())
      for (const type of types()) seen.add(type)
      view.unmount(); resetCanvasStoresForTests()
    }
    expect([...seen].sort()).toEqual(['annotated', 'ask', 'bars', 'callout', 'checklist', 'code', 'compare', 'delta', 'diagram', 'drawio', 'ext', 'facts', 'gallery', 'heading', 'kanban',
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

  it('long form with contents: fills its tab so the contents stay on screen, and marks the section being read', async () => {
    const emit = vi.spyOn((globalThis as unknown as { atelierView: { emit: (name: string, value: unknown) => void } }).atelierView, 'emit')
    mount('longform', 1000)
    const toc = await screen.findByRole('navigation', { name: '目錄' })
    expect(emit).toHaveBeenCalledWith('layout', { fill: true })
    const sections = [...document.querySelectorAll('.bk-flow > .bk-section')] as HTMLElement[]
    sections.forEach((section, index) => { section.getBoundingClientRect = () => ({ top: index < 2 ? -100 : 900 }) as DOMRect })
    await act(async () => { window.dispatchEvent(new Event('scroll')); await new Promise(resolve => requestAnimationFrame(() => resolve(null))) })
    const marked = within(toc).getAllByRole('button').find(button => button.getAttribute('aria-current') === 'location')
    expect(marked?.textContent).toBe(sections[1].getAttribute('aria-label'))
    cleanup()
    expect(emit).toHaveBeenLastCalledWith('layout', { fill: false })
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

  it('diagram: view-only below 700 px; 全螢幕 edits at any width', async () => {
    mount('diagram', 600)
    await screen.findByRole('region', { name: '交付物頁面怎麼產生' })
    await waitFor(() => expect(boards).toHaveLength(1))
    expect(boards[0].viewMode()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '全螢幕' }))
    const dialog = screen.getByRole('dialog', { name: '交付物頁面怎麼產生' })
    expect(within(dialog).getByTestId('excalidraw')).not.toHaveAttribute('data-view-mode')
    expect(screen.getByText('正在全螢幕編輯')).toBeVisible()
    fireEvent.click(within(dialog).getByRole('button', { name: '關閉全螢幕' }))
    await waitFor(() => expect(boards).toHaveLength(1))
    expect(boards[0].viewMode()).toBe(true)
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
  const board = () => boards.at(-1)!
  const diagramEdits = (daemon: ReturnType<typeof blocksDaemon>) => daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'diagram')
  const drawingOf = (input: any) => input.op.drawing as FakeElement[]
  const flow = (doc: any) => doc.sections[0].blocks[0]
  /** Saves wait for the drawing to rest. */
  const rested = (check: () => void) => waitFor(check, { timeout: SAVE_AFTER_MS + 2000 })
  const rest = () => act(() => new Promise(resolve => setTimeout(resolve, SAVE_AFTER_MS + 200)))
  const move = (id: string, dx: number) => act(() => board().draw(elements => elements.map(element => element.id === id ? { ...element, x: (element.x as number) + dx, version: element.version + 1 } : element)))
  const at = (id: string) => board().elements().find(element => element.id === id)

  async function editor(daemon = blocksDaemon(FIXTURE_PAGES), size = 1000) {
    const mounted = mount('diagram', size, daemon)
    await waitFor(() => expect(boards).toHaveLength(1))
    return mounted
  }

  it('draws the page\'s steps and connections as shapes and arrows, and saves nothing until the person changes something', async () => {
    const { daemon } = await editor()
    expect(board().viewMode()).toBe(false)
    expect(at('n8')).toMatchObject({ type: 'diamond' })
    expect(within(screen.getByTestId('excalidraw')).getByText('Agent 執行步驟')).toBeTruthy()
    // Selecting or scrolling reports the same shapes again: no change.
    act(() => board().draw(elements => [...elements]))
    await rest()
    expect(diagramEdits(daemon)).toHaveLength(0)
    expect(screen.queryByText(/你改了/)).toBeNull()
  })

  it('a change is saved once the drawing rests, as the whole drawing on the page\'s revision; the host reads the steps from it', async () => {
    const { daemon } = await editor()
    const was = at('n7')!.x as number
    move('n7', 40)
    move('n7', 8)
    expect(screen.getByText('你改了 1 處')).toBeVisible()
    await rested(() => expect(diagramEdits(daemon)).toHaveLength(1))
    const sent = diagramEdits(daemon)[0].input
    expect(sent).toMatchObject({ canvasId: 'p-diagram', baseRev: 3, blockId: 'flow', op: { kind: 'diagram' } })
    expect(drawingOf(sent).find(element => element.id === 'n7')).toMatchObject({ x: was + 48 })
    await waitFor(() => expect(daemon.rev('diagram')).toBe(4))
    expect(flow(daemon.doc('diagram')).nodes.find((entry: any) => entry.id === 'n7')).toMatchObject({ label: '使用者檢視頁面', x: was + 48 })
  })

  it('on a newer drawing written meanwhile, lays the person\'s change on it and shows both', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    await editor(daemon)
    const shown = board().elements()
    daemon.agentWrite('diagram', doc => {
      const added = { id: 'agent-box', type: 'rectangle', x: 0, y: 600, width: 160, height: 60, version: 1 }
      Object.assign(flow(doc), { drawing: [...shown, added] })
    })
    move('n7', 48)
    await rested(() => expect(diagramEdits(daemon).at(-1)?.input.baseRev).toBe(4))
    const sent = drawingOf(diagramEdits(daemon).at(-1)!.input)
    expect(sent.map(element => element.id)).toContain('agent-box')
    expect(sent.find(element => element.id === 'n7')?.version).toBe(2)
    await waitFor(() => expect(daemon.rev('diagram')).toBe(5))
    await waitFor(() => expect(at('agent-box')).toBeTruthy())
    expect(at('n7')?.version).toBe(2)
  })

  it('when the agent redraws the steps without a drawing, the editor shows its version and says the change was not applied', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    await editor(daemon)
    daemon.agentWrite('diagram', doc => { flow(doc).nodes.push({ id: 'n-agent', label: '人工驗收', shape: 'box', x: 0, y: 480 }) })
    move('n7', 48)
    expect(await screen.findByText('agent 重畫了這張圖，你剛才的改動沒有套上。', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    await waitFor(() => expect(at('n-agent')).toBeTruthy())
    expect(diagramEdits(daemon)).toHaveLength(1)
    expect(screen.queryByText(/你改了/)).toBeNull()
  })

  it('a tick the host already had (wrote: false) does not move the diagram past the agent\'s newer version', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    await editor(daemon)
    // The device reads rev 3. The agent then writes rev 4: a new step, and item a ticked.
    daemon.agentWrite('diagram', doc => {
      flow(doc).nodes.push({ id: 'n-agent', label: '人工驗收', shape: 'box', x: 0, y: 480 })
      ;(doc as any).sections[0].blocks[1].items[0].checked = true
    })
    fireEvent.click(screen.getByRole('checkbox', { name: '看過流程圖' }))
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.edit')?.input).toMatchObject({ baseRev: 3, op: { kind: 'check', itemId: 'a', checked: true } }))
    // The host answered `wrote: false, rev: 4`; the read that follows brings the agent's step in.
    await waitFor(() => expect(at('n-agent')).toBeTruthy())
    move('n7', 48)
    await rested(() => expect(diagramEdits(daemon)).toHaveLength(1))
    const sent = diagramEdits(daemon)[0].input
    expect(sent.baseRev).toBe(4)
    expect(drawingOf(sent).map(element => element.id)).toContain('n-agent')
    await waitFor(() => expect(daemon.rev('diagram')).toBe(5))
  })

  it('a save the host refuses is dropped and the editor goes back to what was saved, never sent again', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    let refuse = true
    daemon.hooks.before = (path, input) => path === 'taskPage.edit' && input.op.kind === 'diagram' && refuse ? { ok: false, error: '流程圖太大' } : undefined
    await editor(daemon)
    const was = at('n7')!.x
    move('n7', 48)
    expect(await screen.findByText('主機沒有收下最近的改動（流程圖太大），已回到上次存下的樣子。', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    await waitFor(() => expect(at('n7')!.x).toBe(was))
    expect(screen.queryByText(/你改了/)).toBeNull()
    await rest()
    expect(diagramEdits(daemon)).toHaveLength(1)
    refuse = false
    move('n6', 48)
    await rested(() => expect(diagramEdits(daemon)).toHaveLength(2))
    expect(drawingOf(diagramEdits(daemon)[1].input).find(element => element.id === 'n7')?.x).toBe(was)
  })

  it('a drawing over the page\'s limits is not sent and goes back, saying why', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    await editor(daemon)
    act(() => board().draw(elements => [...elements, ...Array.from({ length: 2001 }, (_, index) => ({ id: `line-${index}`, type: 'line', x: index, y: 0, version: 1 }))]))
    expect(await screen.findByText(/這張圖太大了/, undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    expect(diagramEdits(daemon)).toHaveLength(0)
    await waitFor(() => expect(at('line-0')).toBeUndefined())
  })

  it('交給 agent saves what is still resting, then hands the changes over and says so', async () => {
    const { daemon } = await editor()
    move('n2', 48)
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.sendEdits')?.input).toEqual({ canvasId: 'p-diagram', blockId: 'flow' }))
    expect(diagramEdits(daemon)).toHaveLength(1)
    expect(daemon.calls.findIndex(call => call.path === 'taskPage.edit')).toBeLessThan(daemon.calls.findIndex(call => call.path === 'taskPage.sendEdits'))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
    expect(screen.queryByRole('button', { name: '交給 agent' })).toBeNull()
  })

  it('交給 agent comes back after a reload from the host\'s count', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    await editor(daemon)
    move('n7', 48)
    await rested(() => expect(daemon.rev('diagram')).toBe(4))
    // Reload: a new store on the same host. Nothing local, the host counts one revision not handed over.
    cleanup(); resetCanvasStoresForTests()
    await editor(daemon)
    expect(await screen.findByText('你改了 1 處')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
    expect(daemon.calls.filter(call => call.path === 'taskPage.sendEdits').map(call => call.input)).toEqual([{ canvasId: 'p-diagram', blockId: 'flow' }])
    // The reload drew the saved drawing, not a new one.
    await rest()
    expect(diagramEdits(daemon)).toHaveLength(1)
  })
})

describe('draw.io editor', () => {
  beforeEach(() => setDrawioUrl('atelier-drawio://app/index.html'))
  afterEach(() => setDrawioUrl(null))
  const frame = () => document.querySelector('iframe.bk-drawio-frame') as HTMLIFrameElement | null
  const drawioEdits = (daemon: ReturnType<typeof blocksDaemon>) => daemon.calls.filter(call => call.path === 'taskPage.edit' && call.input.op.kind === 'drawio')
  const arch = (doc: any) => doc.sections[0].blocks[0] as { xml: string }
  const cells = (xml: string) => new Map(parseDrawio(xml).pages.flatMap(page => page.cells.map(cell => [`${page.id}/${cell.id}`, cell.xml] as const)))
  const addBox = (xml: string) => xml.replace('<mxCell id="note"', '<mxCell id="agent-box" value="人工驗收" style="rounded=0;" vertex="1" parent="1"><mxGeometry x="240" y="140" width="120" height="40" as="geometry"/></mxCell><mxCell id="note"')
  const rested = (check: () => void) => waitFor(check, { timeout: SAVE_AFTER_MS + 2000 })
  const rest = () => act(() => new Promise(resolve => setTimeout(resolve, SAVE_AFTER_MS + 200)))

  async function editor(daemon = blocksDaemon(FIXTURE_PAGES)) {
    const mounted = mount('drawio', 1000, daemon)
    await waitFor(() => expect(frame()).toBeTruthy())
    const drawio = fakeDrawio(frame()!)
    await drawio.tell({ event: 'init' })
    return { ...mounted, drawio }
  }

  it('without the bundled editor (the phone) shows the diagram read-only', async () => {
    setDrawioUrl(null)
    mount('drawio')
    const picture = await screen.findByRole('img', { name: '送出流程' })
    expect(within(picture as unknown as HTMLElement).getByText('版本相符？')).toBeTruthy()
    expect(screen.getByText('這裡只能看；在電腦上的 Atelier 可以編輯這張圖。')).toBeVisible()
    expect(screen.queryByRole('button', { name: /匯入/ })).toBeNull()
    expect(frame()).toBeNull()
  })

  it('loads the page\'s file into the editor; a change is saved once it rests, on the page\'s revision, keeping every other cell as it was', async () => {
    const { daemon, drawio } = await editor()
    expect(drawio.told).toEqual([{ action: 'load', xml: normalizeDrawio(DRAWIO_XML), autosave: 1 }])
    // The sandboxed view cannot name the editor's opaque origin: the message goes to that frame's window.
    expect(vi.mocked(frame()!.contentWindow!.postMessage).mock.calls.map(call => call[1])).toEqual(['*'])
    expect(frame()!.src).toContain('offline=1')
    // An autosave of the same file (selecting, scrolling) is no change.
    await drawio.tell({ event: 'autosave', xml: drawio.held })
    await rest()
    expect(drawioEdits(daemon)).toHaveLength(0)
    expect(screen.getByText('已儲存 · 第 3 版')).toBeVisible()
    await drawio.change('value="開始"', 'value="開始（改）"')
    expect(screen.getByText('你改了 1 處')).toBeVisible()
    expect(screen.getByText('儲存中…')).toBeVisible()
    await rested(() => expect(drawioEdits(daemon)).toHaveLength(1))
    expect(drawioEdits(daemon)[0].input).toMatchObject({ canvasId: 'p-drawio', baseRev: 3, blockId: 'arch', op: { kind: 'drawio' } })
    expect(await screen.findByText('已儲存 · 第 4 版')).toBeVisible()
    const before = cells(normalizeDrawio(DRAWIO_XML)), after = cells(arch(daemon.doc('drawio')).xml)
    expect(after.get('pg-flow/start')).toContain('開始（改）')
    expect([...after.keys()]).toEqual([...before.keys()])
    for (const [key, cell] of before) if (key !== 'pg-flow/start') expect(after.get(key)).toBe(cell)
    expect(drawio.loads()).toHaveLength(1)
  })

  it('an agent\'s update is merged into the open editor, not reloaded, and says what it brought', async () => {
    const { daemon, store, drawio } = await editor()
    daemon.agentWrite('drawio', doc => { arch(doc).xml = addBox(arch(doc).xml) })
    await act(() => store.refresh())
    await waitFor(() => expect(drawio.held).toContain('agent-box'))
    expect(drawio.loads()).toHaveLength(1)
    expect(drawio.told.at(-1)).toMatchObject({ action: 'merge' })
    expect(await screen.findByText('agent 剛更新了 1 個圖形，已併入編輯器')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '查看' }))
    expect(screen.getByText(/新增.*人工驗收/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '關閉通知' }))
    expect(screen.queryByText(/agent 剛更新了/)).toBeNull()
    // The merge is the agent's change, not the person's: nothing to save or hand over, also once draw.io
    // saves the agent's cell back with its attributes in draw.io's own order.
    expect(screen.getByText('已儲存 · 第 4 版')).toBeVisible()
    await drawio.tell({ event: 'autosave', xml: drawio.held.replace(/<mxCell id="agent-box".*?<\/mxCell>/, '<mxCell id="agent-box" parent="1" style="rounded=0;" value="人工驗收" vertex="1"><mxGeometry height="40" width="120" x="240" y="140" as="geometry"/></mxCell>') })
    await rest()
    expect(drawioEdits(daemon)).toHaveLength(0)
    expect(screen.queryByText(/你改了/)).toBeNull()
  })

  it('a change saved on an older revision is merged with the agent\'s newer one: both stay, the person\'s cell wins', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    const { drawio } = await editor(daemon)
    await drawio.change('value="開始"', 'value="開始（人）"')
    daemon.agentWrite('drawio', doc => { arch(doc).xml = addBox(arch(doc).xml.replace('value="開始"', 'value="開始（agent）"')) })
    await rested(() => expect(drawioEdits(daemon)).toHaveLength(1))
    expect(drawioEdits(daemon)[0].input.baseRev).toBe(3)
    expect(daemon.rev('drawio')).toBe(5)
    const stored = cells(arch(daemon.doc('drawio')).xml)
    expect(stored.get('pg-flow/start')).toContain('開始（人）')
    expect(stored.has('pg-flow/agent-box')).toBe(true)
    // The open editor gets the agent's box without losing what the person typed, and is not reloaded.
    await waitFor(() => expect(drawio.held).toContain('agent-box'))
    expect(drawio.held).toContain('開始（人）')
    expect(drawio.loads()).toHaveLength(1)
    expect(await screen.findByText('已儲存 · 第 5 版')).toBeVisible()
    expect(screen.getByText('agent 剛更新了 1 個圖形，已併入編輯器')).toBeVisible()
    await rest()
    expect(drawioEdits(daemon)).toHaveLength(1)
  })

  it('a save whose answer was lost (the host restarted) is sent again and found stored: one revision, nothing lost', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    let lose = true
    daemon.hooks.before = (path, input, key) => {
      if (path !== 'taskPage.edit' || !lose) return undefined
      lose = false
      return daemon.client.call(path, input, key).then(() => { throw new Error('socket hang up') })
    }
    const { drawio } = await editor(daemon)
    await drawio.change('value="開始"', 'value="開始（改）"')
    expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 3000 })).toBeVisible()
    expect(daemon.rev('drawio')).toBe(4)
    expect(arch(daemon.doc('drawio')).xml).toContain('開始（改）')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('while the host is down the change stays on the device with 再試一次, and is saved once it is back', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    let down = true
    daemon.hooks.before = path => path === 'taskPage.edit' && down ? Promise.reject(new Error('connect ECONNREFUSED')) : undefined
    const { drawio } = await editor(daemon)
    await drawio.change('value="開始"', 'value="開始（改）"')
    const alert = await screen.findByRole('alert', undefined, { timeout: SAVE_AFTER_MS + 8000 })
    expect(screen.getByText('你改了 1 處')).toBeVisible()
    expect(daemon.rev('drawio')).toBe(3)
    expect(drawio.loads()).toHaveLength(1)
    down = false
    fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
    expect(await screen.findByText('已儲存 · 第 4 版')).toBeVisible()
    expect(arch(daemon.doc('drawio')).xml).toContain('開始（改）')
  }, 20_000)

  it('a change not saved yet is what the editor loads when the page is opened again', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    daemon.hooks.before = path => path === 'taskPage.edit' ? Promise.reject(new Error('connect ECONNREFUSED')) : undefined
    const { store, view, drawio } = await editor(daemon)
    await drawio.change('value="開始"', 'value="開始（改）"')
    view.unmount()
    // The tab is shown again on the same store: the editor asks for the file anew.
    function Page() {
      const state = useSyncExternalStore(store.subscribe, store.get)
      const page = state.list?.canvases.find(entry => entry.id === 'p-drawio')
      return page ? <TaskPage store={store} page={page} shown onFile={() => {}}/> : null
    }
    render(<Page/>)
    await waitFor(() => expect(frame()).toBeTruthy())
    const again = fakeDrawio(frame()!)
    await again.tell({ event: 'init' })
    expect(again.loads()).toHaveLength(1)
    expect(again.loads()[0].xml).toContain('開始（改）')
    expect(screen.getByText('你改了 1 處')).toBeVisible()
  })

  it('a save the host refuses stays on the device as 未儲存 and says why; 再試一次 sends it again, 改回上次存下的 drops it', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    daemon.hooks.before = path => path === 'taskPage.edit' ? { ok: false, error: '圖形太多' } : undefined
    const { drawio } = await editor(daemon)
    await drawio.change('value="開始"', 'value="開始（改）"')
    const alert = await screen.findByRole('alert', undefined, { timeout: SAVE_AFTER_MS + 2000 })
    expect(alert).toHaveTextContent('主機沒有收下最近的改動（圖形太多），改動還在這台裝置上。')
    expect(screen.getByText('未儲存')).toBeVisible()
    expect(screen.getByText('你改了 1 處')).toBeVisible()
    expect(drawio.loads()).toHaveLength(1)
    fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
    await waitFor(() => expect(drawioEdits(daemon)).toHaveLength(2))
    fireEvent.click(await screen.findByRole('button', { name: '改回上次存下的' }))
    expect(drawio.loads()).toHaveLength(2)
    expect(drawio.loads()[1].xml).toBe(normalizeDrawio(DRAWIO_XML))
    expect(screen.getByText('已儲存 · 第 3 版')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/你改了/)).toBeNull()
    await rest()
    expect(drawioEdits(daemon)).toHaveLength(2)
  })

  it('a change the page fails to take in says so, and the editor\'s next change is still saved', async () => {
    const daemon = blocksDaemon(FIXTURE_PAGES)
    const { drawio } = await editor(daemon)
    const broken = vi.spyOn(PageEdits.prototype, 'drawioAutosave').mockImplementationOnce(() => { throw new Error('讀不懂') })
    await drawio.change('value="開始"', 'value="開始（改）"')
    expect(await screen.findByRole('alert')).toHaveTextContent('編輯器的一次改動沒有處理好（讀不懂）')
    broken.mockRestore()
    await drawio.change('value="版本相符？"', 'value="版本相符？（改）"')
    expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    const saved = arch(daemon.doc('drawio')).xml
    expect(saved).toContain('開始（改）')
    expect(saved).toContain('版本相符？（改）')
  })

  const blankPage = (n: number) => `<diagram id="extra-${n}" name="頁 ${n}"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram>`
  it.each<[string, (xml: string) => string, string]>([
    ['with more pages than a file may hold', xml => xml.replace('</mxfile>', `${Array.from({ length: 40 }, (_, n) => blankPage(n)).join('')}</mxfile>`), '這張圖超過 40 頁的上限，最近的改動沒有存下；刪掉一些後會自動儲存。'],
    ['larger than a file may be', xml => xml.replace('value="開始"', `value="${'長'.repeat(70_000)}"`), '這張圖超過 192 KB 的上限，最近的改動沒有存下；刪掉一些後會自動儲存。'],
    ['the page cannot read', () => '<mxfile><diagram id="broken"', '編輯器傳來的內容讀不懂，最近的改動沒有存下。']
  ])('an editor file %s is not saved: it stays in the editor as 未儲存 and says why; the next good change is saved', async (_name, make, message) => {
    const { daemon, drawio } = await editor()
    await drawio.tell({ event: 'autosave', xml: make(drawio.held) })
    expect(await screen.findByRole('alert', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toHaveTextContent(message)
    expect(screen.getByText('未儲存')).toBeVisible()
    await rest()
    expect(drawioEdits(daemon)).toHaveLength(0)
    expect(drawio.loads()).toHaveLength(1)
    await drawio.change('value="開始"', 'value="開始（改）"')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
    expect(arch(daemon.doc('drawio')).xml).toContain('開始（改）')
  })

  describe('drafts on the device', () => {
    // The host's drafts for this view: each window keeps its drafts under its own id while it is open.
    const held = new Set<string>(), tails = new Map<string, Promise<unknown>>()
    const windows: ReturnType<typeof createViewDrafts>[] = []
    beforeEach(() => {
      localStorage.clear(); held.clear(); tails.clear()
      Object.defineProperty(navigator, 'locks', { configurable: true, value: {
        query: async () => ({ held: [...held].map(name => ({ name })) }),
        request: (name: string, call: () => unknown) => {
          const promise = (tails.get(name) ?? Promise.resolve()).catch(() => {}).then(async () => { held.add(name); try { return await call() } finally { held.delete(name) } })
          tails.set(name, promise)
          return promise
        }
      } })
    })
    afterEach(() => { for (const window of windows.splice(0)) window.dispose(); delete (navigator as any).locks })
    /** The view opens in a window of its own (a reload is a new window); the page reads everything anew. */
    function hostWindow() {
      const host = createViewDrafts('atelier-review-canvas', 'https://host', () => {})
      windows.push(host)
      vi.stubGlobal('atelierView', { ...(globalThis as any).atelierView,
        getDrafts: () => host.receive('draft-read', undefined), setDrafts: (changes: unknown) => host.receive('draft-write', changes),
        draftWindow: () => host.receive('draft-window', undefined), takeDrafts: (prefix: string) => host.receive('draft-take', prefix) })
      return host
    }
    const closed = async (view: { unmount(): void }, host?: ReturnType<typeof createViewDrafts>) => {
      view.unmount(); resetCanvasStoresForTests(); host?.dispose()
      await act(() => new Promise(resolve => setTimeout(resolve, 0)))
    }
    const stored = () => Object.values(readViewDrafts('atelier-review-canvas', 'https://host')).map(raw => JSON.parse(raw).xml as string)
    const hostDown = (daemon: ReturnType<typeof blocksDaemon>) => {
      const state = { down: true }
      daemon.hooks.before = path => path === 'taskPage.edit' && state.down ? Promise.reject(new Error('connect ECONNREFUSED')) : undefined
      return state
    }
    const failed = () => screen.findByRole('alert', undefined, { timeout: SAVE_AFTER_MS + 8000 })

    it('a change not saved before the view reloads comes back from the device, merged with a newer version, and is saved', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES), host = hostDown(daemon)
      const before = hostWindow(), first = await editor(daemon)
      await first.drawio.change('value="開始"', 'value="開始（改）"')
      await waitFor(() => expect(stored()).toHaveLength(1))
      await failed()
      await closed(first.view, before)
      daemon.agentWrite('drawio', doc => { arch(doc).xml = addBox(arch(doc).xml) })
      host.down = false
      hostWindow()
      const { drawio } = await editor(daemon)
      expect(drawio.loads()).toHaveLength(1)
      expect(drawio.loads()[0].xml).toContain('開始（改）')
      expect(drawio.loads()[0].xml).toContain('agent-box')
      expect(await screen.findByText('已儲存 · 第 5 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      const saved = arch(daemon.doc('drawio')).xml
      expect(saved).toContain('開始（改）')
      expect(saved).toContain('agent-box')
      await waitFor(() => expect(stored()).toEqual([]))
    }, 20_000)

    it('each open view keeps its own draft: another view neither takes it nor clears it by saving or discarding, and a later view merges every draft left', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES), host = hostDown(daemon)
      const a = hostWindow(), first = await editor(daemon)
      await first.drawio.change('value="開始"', 'value="開始（甲）"')
      await failed()
      // The first view's window stays open; a second view opens beside it.
      await closed(first.view)
      const b = hostWindow(), second = await editor(daemon)
      expect(second.drawio.loads()[0].xml).not.toContain('開始（甲）')
      expect(stored()).toEqual([expect.stringContaining('開始（甲）')])
      await second.drawio.change('value="版本相符？"', 'value="版本相符？（乙）"')
      await waitFor(() => expect(stored()).toHaveLength(2))
      await failed()
      fireEvent.click(screen.getByRole('button', { name: '改回上次存下的' }))
      await waitFor(() => expect(stored()).toEqual([expect.stringContaining('開始（甲）')]))
      host.down = false
      await second.drawio.change('value="版本相符？"', 'value="版本相符？（丙）"')
      expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      expect(stored()).toEqual([expect.stringContaining('開始（甲）')])
      host.down = true
      await second.drawio.change('value="由 agent 維護"', 'value="由 agent 維護（丁）"')
      await waitFor(() => expect(stored()).toHaveLength(2))
      await failed()
      // Both windows close; the next view takes both drafts over and saves them on the newest version.
      a.dispose()
      await closed(second.view, b)
      host.down = false
      hostWindow()
      const third = await editor(daemon)
      for (const change of ['開始（甲）', '版本相符？（丙）', '由 agent 維護（丁）']) expect(third.drawio.loads()[0].xml).toContain(change)
      expect(await screen.findByText('已儲存 · 第 5 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      const saved = arch(daemon.doc('drawio')).xml
      for (const change of ['開始（甲）', '版本相符？（丙）', '由 agent 維護（丁）']) expect(saved).toContain(change)
      await waitFor(() => expect(stored()).toEqual([]))
    }, 40_000)

    it('a draft the device refuses to store is shown as 未儲存 with 再試一次, which stores the same change', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES), host = hostDown(daemon)
      const before = hostWindow()
      const setItem = Storage.prototype.setItem
      const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key.startsWith('atelier.extensionView.drafts.v1/')) throw new Error('裝置空間已滿')
        return setItem.call(this, key, value)
      })
      const { view, drawio } = await editor(daemon)
      await drawio.change('value="開始"', 'value="開始（改）"')
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('這台裝置沒有存下還沒儲存的改動（裝置空間已滿）')
      expect(screen.getByText('未儲存')).toBeVisible()
      expect(stored()).toEqual([])
      // The save fails too; the refused draft still says so first.
      await rest(); await rest()
      expect(screen.getByRole('alert')).toHaveTextContent('這台裝置沒有存下')
      full.mockRestore()
      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '再試一次' }))
      await waitFor(() => expect(stored()).toEqual([expect.stringContaining('開始（改）')]))
      await waitFor(() => expect(screen.getByRole('alert')).not.toHaveTextContent('這台裝置沒有存下'))
      expect(screen.getByText('未儲存')).toBeVisible()
      // What was stored is the change: the next view saves it.
      await closed(view, before)
      host.down = false
      hostWindow()
      await editor(daemon)
      expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      expect(arch(daemon.doc('drawio')).xml).toContain('開始（改）')
    }, 30_000)

    it('a discard the device refuses to store is shown with 再試一次, which removes the draft', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES)
      hostDown(daemon)
      hostWindow()
      const { drawio } = await editor(daemon)
      await drawio.change('value="開始"', 'value="開始（改）"')
      await waitFor(() => expect(stored()).toHaveLength(1))
      await failed()
      const setItem = Storage.prototype.setItem
      const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key.startsWith('atelier.extensionView.drafts.v1/')) throw new Error('裝置空間已滿')
        return setItem.call(this, key, value)
      })
      fireEvent.click(screen.getByRole('button', { name: '改回上次存下的' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('這台裝置沒有刪掉已不需要的改動（裝置空間已滿）')
      expect(stored()).toEqual([expect.stringContaining('開始（改）')])
      full.mockRestore()
      fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '再試一次' }))
      await waitFor(() => expect(stored()).toEqual([]))
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    }, 20_000)

    /** The device refuses to store drafts while `when` says so. */
    const refuse = (when: () => boolean = () => true) => {
      const setItem = Storage.prototype.setItem
      return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key.startsWith('atelier.extensionView.drafts.v1/') && when()) throw new Error('裝置空間已滿')
        return setItem.call(this, key, value)
      })
    }
    /** A view's change left on the device by a closed view, while the host was down. */
    const leftBehind = async (daemon: ReturnType<typeof blocksDaemon>) => {
      const host = hostDown(daemon)
      const before = hostWindow(), first = await editor(daemon)
      await first.drawio.change('value="開始"', 'value="開始（改）"')
      await waitFor(() => expect(stored()).toHaveLength(1))
      await failed()
      await closed(first.view, before)
      host.down = false
    }

    it('drafts of closed views the device refuses to hand over stay there as 未儲存 with 再試一次, which takes them onto the newest version and saves them', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES)
      await leftBehind(daemon)
      const full = refuse()
      hostWindow()
      const { drawio, store } = await editor(daemon)
      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('這次沒能接手（裝置空間已滿）')
      expect(screen.getByText('未儲存')).toBeVisible()
      // Nothing of this view's own to drop: only a retry is offered.
      expect(screen.queryByRole('button', { name: '改回上次存下的' })).toBeNull()
      expect(drawio.loads()[0].xml).toBe(normalizeDrawio(DRAWIO_XML))
      expect(stored()).toEqual([expect.stringContaining('開始（改）')])
      // A newer version arrives before the retry: the draft is laid onto it.
      daemon.agentWrite('drawio', doc => { arch(doc).xml = addBox(arch(doc).xml) })
      await act(() => store.refresh())
      await waitFor(() => expect(drawio.held).toContain('agent-box'))
      full.mockRestore()
      fireEvent.click(within(alert).getByRole('button', { name: '再試一次' }))
      expect(await screen.findByText('已儲存 · 第 5 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      for (const xml of [drawio.held, arch(daemon.doc('drawio')).xml]) { expect(xml).toContain('開始（改）'); expect(xml).toContain('agent-box') }
      await waitFor(() => expect(stored()).toEqual([]))
      expect(screen.queryByRole('alert')).toBeNull()
    }, 20_000)

    it('a draft taken over whose write the device refuses stays in storage: the next view takes it again and saves it', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES)
      await leftBehind(daemon)
      const down = hostDown(daemon)
      // The take is written; the write that keeps the draft as this view's (and removes the source) is refused.
      let writes = 0
      const full = refuse(() => ++writes > 1)
      const later = hostWindow(), { view } = await editor(daemon)
      expect(await screen.findByRole('alert')).toHaveTextContent('這台裝置沒有存下還沒儲存的改動（裝置空間已滿）')
      await rest()
      expect(stored()).toEqual([expect.stringContaining('開始（改）')])
      full.mockRestore()
      await closed(view, later)
      down.down = false
      hostWindow()
      await editor(daemon)
      expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      expect(arch(daemon.doc('drawio')).xml).toContain('開始（改）')
      await waitFor(() => expect(stored()).toEqual([]))
    }, 30_000)

    const boxes = (tag: string, count: number) => (xml: string) => xml.replace('<mxCell id="note"', `${Array.from({ length: count }, (_, n) => `<mxCell id="${tag}-${n}" vertex="1" parent="1"/>`).join('')}<mxCell id="note"`)
    it('two drafts that together pass the cell limit are both kept and held, also after a reload; corrected, the result is saved', async () => {
      const daemon = blocksDaemon(FIXTURE_PAGES), host = hostDown(daemon)
      const a = hostWindow(), first = await editor(daemon)
      first.drawio.held = boxes('甲', 2100)(first.drawio.held)
      await first.drawio.tell({ event: 'autosave', xml: first.drawio.held })
      await waitFor(() => expect(stored()).toHaveLength(1))
      await failed()
      await closed(first.view)
      const b = hostWindow(), second = await editor(daemon)
      second.drawio.held = boxes('乙', 2100)(second.drawio.held)
      await second.drawio.tell({ event: 'autosave', xml: second.drawio.held })
      await waitFor(() => expect(stored()).toHaveLength(2))
      await failed()
      a.dispose()
      await closed(second.view, b)
      host.down = false
      const both = (xml: string) => { expect(xml).toContain('甲-2099'); expect(xml).toContain('乙-2099') }
      const c = hostWindow(), third = await editor(daemon)
      expect(await screen.findByRole('alert')).toHaveTextContent('這張圖超過 4000 個圖形的上限')
      both(third.drawio.held)
      // Both live on in one draft, which this view wrote before the two were removed.
      await waitFor(() => expect(stored()).toHaveLength(1))
      both(stored()[0])
      await closed(third.view, c)
      hostWindow()
      const fourth = await editor(daemon)
      expect(await screen.findByRole('alert')).toHaveTextContent('這張圖超過 4000 個圖形的上限')
      both(fourth.drawio.held)
      expect(daemon.rev('drawio')).toBe(3)
      // The person deletes half of one draft's boxes: the rest is saved.
      fourth.drawio.held = fourth.drawio.held.replace(/<mxCell id="乙-(?:1\d{3}|20\d\d)"[^>]*?(?:\/>|><\/mxCell>)/g, '')
      expect(fourth.drawio.held).not.toContain('乙-2099')
      await fourth.drawio.tell({ event: 'autosave', xml: fourth.drawio.held })
      expect(await screen.findByText('已儲存 · 第 4 版', undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      const saved = arch(daemon.doc('drawio')).xml
      for (const kept of ['甲-2099', '乙-999']) expect(saved).toContain(kept)
      expect(saved).not.toContain('乙-1000')
      await waitFor(() => expect(stored()).toEqual([]))
    }, 40_000)

    const overPages = (xml: string) => xml.replace('</mxfile>', `${Array.from({ length: 40 }, (_, n) => blankPage(n)).join('')}</mxfile>`)
    it.each<[string, 'opened again' | 'reloaded' | 'kept open', boolean, 'in the editor' | 'by importing a file']>([
      ['opened again', 'opened again', false, 'in the editor'],
      ['reloaded', 'reloaded', false, 'in the editor'],
      ['reloaded, corrected by importing a file', 'reloaded', false, 'by importing a file'],
      ['opened again, with a newer version arriving while it is held', 'opened again', true, 'in the editor'],
      ['reloaded, with a newer version arriving while it is held', 'reloaded', true, 'in the editor'],
      ['kept open, with a newer version the editor fails to merge', 'kept open', true, 'in the editor']
    ])('a file over a limit, %s, stays held; corrected, it is saved on the newest version and later changes are too', async (_name, how, newer, fix) => {
      const daemon = blocksDaemon(FIXTURE_PAGES)
      const before = hostWindow(), first = await editor(daemon)
      first.drawio.held = overPages(first.drawio.held)
      await first.drawio.tell({ event: 'autosave', xml: first.drawio.held })
      await waitFor(() => expect(stored()).toHaveLength(1))
      if (how === 'reloaded') { await closed(first.view, before); hostWindow() } else if (how === 'opened again') first.view.unmount()
      const { drawio, store } = how === 'kept open' ? first : await editor(daemon)
      expect(drawio.held).toContain('頁 39')
      expect(await screen.findByRole('alert')).toHaveTextContent('這張圖超過 40 頁的上限')
      expect(screen.getByText('未儲存')).toBeVisible()
      if (newer) {
        drawio.failMerge = how === 'kept open'
        daemon.agentWrite('drawio', doc => { arch(doc).xml = addBox(arch(doc).xml) })
        await act(() => store.refresh())
        await rest()
        // The held file stays in the editor and on the device; the newer version waits for the correction.
        expect(drawio.held).toContain('頁 39')
        expect(stored()).toEqual([expect.stringContaining('頁 39')])
        expect(screen.getByRole('alert')).toHaveTextContent('這張圖超過 40 頁的上限')
        expect(drawioEdits(daemon)).toHaveLength(0)
        drawio.failMerge = false
      }
      // The person deletes the extra pages and changes a cell (or imports a file made so): the file can be saved again.
      const corrected = normalizeDrawio(DRAWIO_XML).replace('value="開始"', 'value="開始（改）"')
      if (fix === 'by importing a file') {
        const picked = Object.assign(new File([corrected], 'fixed.drawio'), { text: async () => corrected })
        await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [picked] } }) })
        await waitFor(() => expect(drawio.loads().at(-1)?.xml).toContain('開始（改）'))
      } else {
        drawio.held = corrected
        await drawio.tell({ event: 'autosave', xml: drawio.held })
      }
      expect(screen.queryByRole('alert')).toBeNull()
      const rev = newer ? 5 : 4
      expect(await screen.findByText(`已儲存 · 第 ${rev} 版`, undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      if (newer) expect(drawio.held).toContain('agent-box')
      await drawio.change('value="版本相符？"', 'value="版本相符？（改）"')
      expect(await screen.findByText(`已儲存 · 第 ${rev + 1} 版`, undefined, { timeout: SAVE_AFTER_MS + 2000 })).toBeVisible()
      const saved = arch(daemon.doc('drawio')).xml
      expect(saved).toContain('開始（改）')
      expect(saved).toContain('版本相符？（改）')
      expect(saved).not.toContain('頁 39')
      if (newer) expect(saved).toContain('agent-box')
      await waitFor(() => expect(stored()).toEqual([]))
    }, 20_000)
  })

  it('Esc in the editor closes full screen without reloading the editor', async () => {
    const { drawio } = await editor()
    fireEvent.click(screen.getByRole('button', { name: '全螢幕' }))
    expect(screen.getByRole('button', { name: '關閉全螢幕' })).toBeVisible()
    await drawio.tell({ event: 'atelier-escape' })
    expect(screen.queryByRole('button', { name: '關閉全螢幕' })).toBeNull()
    expect(drawio.loads()).toHaveLength(1)
  })

  it('匯入 .drawio expands a compressed file, loads it and saves it; an unreadable file is refused; 匯出 downloads the file as it is', async () => {
    const { daemon, drawio } = await editor()
    const model = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="imported" value="匯入的圖形" style="ellipse;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="80" as="geometry"/></mxCell></root></mxGraphModel>'
    const packed = deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64')
    const file = `<mxfile host="app.diagrams.net"><diagram id="pg-new" name="新頁">${packed}</diagram></mxfile>`
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement
    // jsdom's files cannot be read as text: the picked file says what it holds.
    const picked = (text: string, name: string) => Object.assign(new File([text], name), { text: async () => text })
    await act(async () => { fireEvent.change(picker, { target: { files: [picked(file, 'flow.drawio')] } }) })
    await waitFor(() => expect(drawio.loads()).toHaveLength(2))
    expect(drawio.loads()[1].xml).toContain('匯入的圖形')
    await rested(() => expect(drawioEdits(daemon)).toHaveLength(1))
    const saved = parseDrawio(drawioEdits(daemon)[0].input.op.xml)
    expect(saved.pages.map(page => page.name)).toEqual(['新頁'])
    expect(saved.pages[0].cells.map(cell => cell.id)).toContain('imported')
    await act(async () => { fireEvent.change(picker, { target: { files: [picked('not a diagram', 'notes.drawio')] } }) })
    expect(await screen.findByRole('alert')).toHaveTextContent('這不是能讀的 .drawio 檔')
    expect(drawio.loads()).toHaveLength(2)

    // jsdom makes no object URLs: the download is caught at the link.
    let blob: Blob | null = null, name = ''
    const { createObjectURL, revokeObjectURL } = URL
    Object.assign(URL, { createObjectURL: (value: Blob) => { blob = value; return 'blob:drawio' }, revokeObjectURL: () => {} })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { name = this.download })
    try {
      fireEvent.click(screen.getByRole('button', { name: '匯出 .drawio' }))
      await act(() => new Promise(resolve => setTimeout(resolve, 0)))
    } finally { Object.assign(URL, { createObjectURL, revokeObjectURL }) }
    expect(name).toBe('送出流程.drawio')
    const text = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as string); reader.readAsText(blob!) })
    expect(parseDrawio(text).pages[0].cells.map(cell => cell.id)).toContain('imported')
  })

  it('交給 agent saves what is still resting, then hands the changes over and says so', async () => {
    const { daemon, drawio } = await editor()
    await drawio.change('value="開始"', 'value="開始（改）"')
    fireEvent.click(screen.getByRole('button', { name: '交給 agent' }))
    await waitFor(() => expect(daemon.calls.find(call => call.path === 'taskPage.sendEdits')?.input).toEqual({ canvasId: 'p-drawio', blockId: 'arch' }))
    expect(drawioEdits(daemon)).toHaveLength(1)
    expect(daemon.calls.findIndex(call => call.path === 'taskPage.edit')).toBeLessThan(daemon.calls.findIndex(call => call.path === 'taskPage.sendEdits'))
    expect(await screen.findByText('已交給 agent')).toBeVisible()
  })
})

describe('pictures', () => {
  const opened: MediaRequest[] = []
  beforeEach(() => { opened.length = 0; setMediaOpener(async request => { opened.push(request) }) })
  afterEach(() => setMediaOpener(null))

  it('a gallery picture opens the block\'s pictures full size at the one tapped', async () => {
    mount('dashboard')
    fireEvent.click(await screen.findByRole('button', { name: '放大看：窄面板' }))
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ title: '圖片', openId: 'shot-narrow', image: { procedure: 'canvas.asset', input: { canvasId: 'p-dashboard' }, key: 'sha256' } })
    expect(opened[0].items.map(item => item.id)).toEqual(['shot-wide', 'shot-narrow', 'shot-phone', 'shot-dark'])
  })

  it('compare switches between the drag slider and side by side; either opens full size', async () => {
    mount('diagram')
    const modes = await screen.findByRole('group', { name: '對照方式' })
    expect(within(modes).getByRole('button', { name: '拖曳對照' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '放大看' }))
    expect(opened.at(-1)?.items.map(item => item.id)).toEqual(['shot-before', 'shot-after'])
    fireEvent.click(within(modes).getByRole('button', { name: '並排' }))
    expect(within(modes).getByRole('button', { name: '並排' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: /放大看：.*新的頁面列/ }))
    expect(opened.at(-1)?.openId).toBe('shot-after')
    fireEvent.click(within(modes).getByRole('button', { name: '拖曳對照' }))
    expect(screen.queryByRole('button', { name: /放大看：.*新的頁面列/ })).toBeNull()
  })

  it('an annotated screenshot opens full size', async () => {
    mount('diagram')
    fireEvent.click(await screen.findByRole('button', { name: '放大看圖片' }))
    expect(opened.at(-1)?.openId).toBe('shot-annotated')
  })
})

describe('answers: posting and refusals', () => {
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
})
