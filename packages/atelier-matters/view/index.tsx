import { createRoot } from 'react-dom/client'
import { MattersPanel } from './Matters'
import type { ViewBridge } from './bridge'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root') ?? document.getElementById('atelier-extension-view') ?? document.body.appendChild(document.createElement('div'))
createRoot(root).render(<MattersPanel view={globalThis.atelierView}/>)
