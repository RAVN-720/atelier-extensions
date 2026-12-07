// Visual proof page for canvas pages placed by frames (not shipped). Renders the package's TaskPage for one canvas
// against the in-memory board daemon: 11 rows of "step words | screen | screen (| screen)", phone screens at w 390.
// Built and photographed by view/preview/shoot.mjs; query: ?theme=dark|light&width=1400&height=900
import '../view.css'
import { createRoot } from 'react-dom/client'
import { useSyncExternalStore } from 'react'
import type { CanvasPage } from '../src/shared/contracts/canvas'
import { canvasStore } from '../src/client/canvas/canvas-store'
import { TaskPage } from '../src/client/screens/pages/TaskPage'
import { boardDaemon } from '../src/client/screens/canvas/board-mock'
import { VIEW_THEME_KEYS } from './view-theme'

const params = new URLSearchParams(location.search)
const width = Number(params.get('width') ?? 1400), height = Number(params.get('height') ?? 900)

function forwardTheme() {
  const probe = document.getElementById('host-probe')!
  const values = VIEW_THEME_KEYS.map(key => [key, getComputedStyle(probe).getPropertyValue(key)] as const)
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-host-css]')) link.disabled = true
  probe.remove()
  for (const [key, value] of values) if (value) document.documentElement.style.setProperty(key, value.trim())
  document.documentElement.style.colorScheme = params.get('theme') === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark'
}

// Mock phone screenshots: a sketch of an app screen in fixed picture colours (they are content, not UI).
function picture(sha: string) {
  const w = 390, h = 844, [row, column] = sha.split('-').slice(1).map(Number), hue = (row * 37 + column * 11) % 360
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="hsl(${hue} 14% 16%)"/><rect width="${w}" height="92" fill="hsl(${hue} 16% 22%)"/>
<rect x="20" y="52" width="150" height="20" rx="6" fill="hsl(${hue} 30% 70%)"/>
<rect x="20" y="120" width="350" height="180" rx="16" fill="hsl(${hue} 22% 32%)"/>
${[0, 1, 2, 3, 4].map(i => `<rect x="20" y="${330 + i * 70}" width="350" height="54" rx="12" fill="hsl(${hue} 12% 24%)"/><rect x="36" y="${348 + i * 70}" width="${200 - i * 22}" height="16" rx="8" fill="hsl(${hue} 12% 52%)"/>`).join('')}
<rect x="20" y="${h - 96}" width="350" height="56" rx="28" fill="hsl(${hue} 40% 58%)"/>
<text x="${w / 2}" y="222" font-family="sans-serif" font-size="40" text-anchor="middle" fill="hsl(${hue} 40% 88%)">${row}.${column}</text></svg>`
  return { mimeType: 'image/svg+xml', dataBase64: btoa(svg) }
}

const STEPS = ['打開 App', '登入', '選擇方案', '填寫資料', '上傳證件', '確認條款', '付款', '等待審核', '審核通過', '首次設定', '完成']
const TEXT_W = 560, PHONE_W = 390, GAP = 64, ROW = 844 + 220
const pages: CanvasPage[] = STEPS.flatMap((step, row) => {
  const screens = row % 3 === 1 ? 3 : 2, y = row * ROW
  return [
    { id: `step-${row + 1}`, title: `步驟 ${row + 1}`, frame: { x: 0, y, w: TEXT_W },
      blocks: [{ id: 'words', nature: 'evidence', text: `${step}：${row % 2 ? '畫面左邊是操作前，右邊是操作後。' : '使用者從上一步進來，看到這兩個畫面。'}` }] },
    ...Array.from({ length: screens }, (_, column): CanvasPage => ({
      id: `screen-${row + 1}-${column + 1}`, title: `${step} · ${column + 1}`, frame: { x: TEXT_W + GAP + column * (PHONE_W + GAP), y, w: PHONE_W },
      ...(row === 3 && column === 1 ? { result: 'fail' as const } : row === 0 ? { result: 'pass' as const } : {}),
      blocks: [{ id: 'shot', nature: 'evidence', image: { sha256: `shot-${row + 1}-${column + 1}`, mime: 'image/png', width: 390, height: 844, bytes: 1 } }]
    }))
  ]
})

const daemon = boardDaemon(pages, { title: '註冊流程', asset: picture })
;(window as any).__daemon = daemon
;(globalThis as any).atelierView = { emit: () => {}, onDeviceState: () => () => {}, setDeviceState: async () => {}, requestHost: async (name: string) => name === 'decisionDraftsRead' ? '{}' : name === 'localHas' ? false : name === 'localRead' ? [] : undefined }

function Preview() {
  const store = canvasStore(daemon.client, 'task')
  const state = useSyncExternalStore(store.subscribe, store.get)
  const page = state.list?.canvases[0]
  if (!state.list) void store.refresh()
  if (page && state.details[page.id]) (window as any).__ready = true
  return <main className="preview-frame" style={{ width, height }}>
    {page && <TaskPage store={store} page={page} shown onFile={() => {}}/>}
  </main>
}

forwardTheme()
createRoot(document.getElementById('root')!).render(<Preview/>)
