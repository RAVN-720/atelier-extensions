// Live check page for draw.io diagrams (not shipped): the blocks page that holds the diagram (its tab) above a canvas
// page whose card shows the same diagram, read through one client as in the host, with the bundled draw.io editor
// served at ?drawio=<url>. Driven by view/preview/shoot.mjs `drawio`; query: ?drawio=<url>&theme=dark|light&width=1400
import '../view.css'
import { createRoot } from 'react-dom/client'
import { useState, useSyncExternalStore } from 'react'
import type { CanvasList } from '../src/shared/contracts/canvas'
import type { WorkspaceClient } from '../src/client/transport'
import { canvasStore } from '../src/client/canvas/canvas-store'
import { TaskPage } from '../src/client/screens/pages/TaskPage'
import { FIXTURE_PAGES } from '../src/client/screens/pages/blocks/blocks-fixtures'
import { blocksDaemon } from '../src/client/screens/pages/blocks/blocks-mock'
import { setDrawioUrl } from '../src/client/screens/pages/blocks/drawio-url'
import { boardDaemon } from '../src/client/screens/canvas/board-mock'
import { VIEW_THEME_KEYS } from './view-theme'

const params = new URLSearchParams(location.search)
const width = Number(params.get('width') ?? 1400)

function forwardTheme() {
  const probe = document.getElementById('host-probe')!
  const values = VIEW_THEME_KEYS.map(key => [key, getComputedStyle(probe).getPropertyValue(key)] as const)
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-host-css]')) link.disabled = true
  probe.remove()
  for (const [key, value] of values) if (value) document.documentElement.style.setProperty(key, value.trim())
  document.documentElement.style.colorScheme = params.get('theme') === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark'
}

(globalThis as any).atelierView = { emit: () => {}, onDeviceState: () => () => {}, setDeviceState: async () => {}, requestHost: async (name: string) => name === 'decisionDraftsRead' ? '{}' : name === 'localHas' ? false : name === 'localRead' ? [] : undefined }
const blocks = blocksDaemon(FIXTURE_PAGES)
const board = boardDaemon([{ id: 'chart', title: '送出流程', frame: { x: 0, y: 0, w: 760 },
  blocks: [{ id: 'chart', nature: 'evidence', drawio: { page: blocks.canvasId('drawio'), block: 'arch' } }] }], { title: '畫布' })
const tabId = blocks.canvasId('drawio')
const blockPages = new Set(FIXTURE_PAGES.map(page => blocks.canvasId(page.key)))
const client = {
  connection: { url: 'mock://task' },
  watch: async () => {},
  async call<T>(path: string, input?: any, key?: string): Promise<T> {
    if (path !== 'canvas.list') return (blockPages.has(input?.canvasId) ? blocks : board).client.call<T>(path, input, key)
    const [a, b] = await Promise.all([board.client.call<CanvasList>(path, input, key), blocks.client.call<CanvasList>(path, input, key)])
    return { ...a, canvases: [...a.canvases, ...b.canvases], revision: `${a.revision}/${b.revision}` } as T
  }
} as unknown as WorkspaceClient
const store = canvasStore(client, 'task')
Object.assign(window, { __daemon: blocks, __board: board, __store: store })
setDrawioUrl(params.get('drawio'))

function Preview() {
  const state = useSyncExternalStore(store.subscribe, store.get)
  // Closing and opening the task again: both pages unmount, then mount from the daemon's stored versions.
  const [mounted, setMounted] = useState(true)
  ;(window as any).__reopen = () => { setMounted(false); setTimeout(() => { setMounted(true); void store.refresh() }, 300) }
  if (!state.list) void store.refresh()
  const tab = state.list?.canvases.find(page => page.id === tabId)
  const canvas = state.list?.canvases.find(page => page.kind === 'canvas')
  if (tab && canvas && state.details[tab.id] && state.details[canvas.id]) (window as any).__ready = true
  return <main className="preview-frame" style={{ width }}>
    {mounted && <>
      <section data-pane="tab" style={{ height: 760 }}>{tab && <TaskPage store={store} page={tab} shown onFile={() => {}}/>}</section>
      <section data-pane="canvas" style={{ height: 820, marginTop: 24 }}>{canvas && <TaskPage store={store} page={canvas} shown onFile={() => {}}/>}</section>
    </>}
  </main>
}

forwardTheme()
createRoot(document.getElementById('root')!).render(<Preview/>)
