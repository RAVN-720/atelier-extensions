import { createRoot } from 'react-dom/client'
import type { ViewBridge } from '../../../view-ui/bridge'
import { UsageAnalyticsPanel } from './UsageAnalyticsPanel'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root') ?? document.getElementById('atelier-extension-view') ?? document.body.appendChild(document.createElement('div'))
createRoot(root).render(<UsageAnalyticsPanel view={globalThis.atelierView}/>)
