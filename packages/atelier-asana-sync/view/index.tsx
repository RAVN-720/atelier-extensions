import { createRoot } from 'react-dom/client'
import type { ExternalViewBridge as ViewBridge } from '../../../view-ui/bridge'
import { AsanaSyncSettings } from './AsanaSyncSettings'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root') ?? document.getElementById('atelier-extension-view') ?? document.body.appendChild(document.createElement('div'))
createRoot(root).render(<AsanaSyncSettings view={globalThis.atelierView}/>)
