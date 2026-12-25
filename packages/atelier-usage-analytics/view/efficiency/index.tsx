import { createRoot } from 'react-dom/client'
import type { ViewBridge } from '../../../../view-ui/bridge'
import { EfficiencyReport } from './EfficiencyReport'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root') ?? document.getElementById('atelier-extension-view') ?? document.body.appendChild(document.createElement('div'))
createRoot(root).render(<EfficiencyReport view={globalThis.atelierView}/>)
