// Visual proof page for blocks pages (not shipped). Renders the package's TaskPage against the in-memory
// blocks daemon, in a frame of the asked width, with only the theme tokens the host forwards to a view.
// Built and photographed by view/preview/shoot.mjs; query: ?page=<fixture key>&width=900&theme=dark|light[&variant=stellar][&seed=feedback]
import '../view.css'
import { createRoot } from 'react-dom/client'
import { useSyncExternalStore } from 'react'
import { canvasStore } from '../src/client/canvas/canvas-store'
import { TaskPage } from '../src/client/screens/pages/TaskPage'
import { FIXTURE_PAGES } from '../src/client/screens/pages/blocks/blocks-fixtures'
import { blocksDaemon } from '../src/client/screens/pages/blocks/blocks-mock'
import { VIEW_THEME_KEYS } from './view-theme'

const params = new URLSearchParams(location.search)
const pageKey = params.get('page') ?? 'longform', width = Number(params.get('width') ?? 900)

// The host forwards these computed tokens into a view's frame; nothing else of its CSS reaches the view.
function forwardTheme() {
  const probe = document.getElementById('host-probe')!
  const values = VIEW_THEME_KEYS.map(key => [key, getComputedStyle(probe).getPropertyValue(key)] as const)
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-host-css]')) link.disabled = true
  probe.remove()
  for (const [key, value] of values) if (value) document.documentElement.style.setProperty(key, value.trim())
  document.documentElement.style.colorScheme = params.get('theme') === 'light' ? 'light' : 'dark'
  // As the host's frame does with the forwarded color-scheme.
  document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark'
}

// Mock screenshots: a sketch of a panel with a label, in fixed picture colours (they are content, not UI).
function picture(sha: string) {
  const portrait = sha === 'shot-phone', w = portrait ? 800 : 1280, h = portrait ? 1280 : 800
  const hue = [...sha].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="hsl(${hue} 18% 22%)"/><rect x="0" y="0" width="${w}" height="64" fill="hsl(${hue} 18% 28%)"/>
<rect x="32" y="20" width="220" height="24" rx="6" fill="hsl(${hue} 30% 70%)"/><rect x="32" y="104" width="${w * 0.28}" height="${h - 150}" rx="14" fill="hsl(${hue} 16% 30%)"/>
<rect x="${w * 0.33}" y="104" width="${w * 0.62}" height="${h * 0.36}" rx="14" fill="hsl(${hue} 22% 36%)"/>
${[0, 1, 2, 3].map(i => `<rect x="${w * 0.33}" y="${h * 0.52 + i * 44}" width="${w * (0.5 - i * 0.08)}" height="18" rx="9" fill="hsl(${hue} 12% 52%)"/>`).join('')}
<text x="${w * 0.64}" y="${104 + h * 0.2}" font-family="sans-serif" font-size="${portrait ? 54 : 46}" text-anchor="middle" fill="hsl(${hue} 40% 88%)">${sha.replace('shot-', '')}</text></svg>`
  return { mimeType: 'image/svg+xml', dataBase64: btoa(svg) }
}

const daemon = blocksDaemon(FIXTURE_PAGES, { asset: picture })
;(window as any).__daemon = daemon
// `seed=feedback`: comments already on the long form, one on words with the agent's reply, one on a block.
if (params.get('seed') === 'feedback') {
  daemon.addThread('longform', { pageId: 'blocks', blockId: 's0.b3.markdown', shape: { kind: 'text', quote: '其餘由 agent 在步驟裡產生', prefix: '說明固定，', suffix: '。' } },
    '這句要講清楚是哪一個步驟產生', ['改成「其餘由產出它的步驟建立」，下一版會換掉。'])
  daemon.addThread('longform', { pageId: 'blocks', blockId: 's1.b2', shape: { kind: 'page' } }, '這段引用可以拿掉')
}
;(globalThis as any).atelierView = { emit: () => {}, requestHost: async (name: string) => name === 'decisionDraftsRead' ? '{}' : name === 'localHas' ? false : name === 'localRead' ? [] : undefined }

function Preview() {
  const store = canvasStore(daemon.client, 'task')
  const state = useSyncExternalStore(store.subscribe, store.get)
  const page = state.list?.canvases.find(entry => entry.id === daemon.canvasId(pageKey))
  if (!state.list) void store.refresh()
  if (page && state.details[page.id]) (window as any).__ready = true
  return <main className="preview-frame" style={{ width }}>
    {page && <TaskPage store={store} page={page} shown onFile={() => {}}/>}
  </main>
}

forwardTheme()
createRoot(document.getElementById('root')!).render(<Preview/>)
