import { createRoot } from 'react-dom/client'
import type { ExternalViewBridge as ViewBridge } from '../../../../view-ui/bridge'
import { TimeboxBadgeView } from './TimeboxBadgeView'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<TimeboxBadgeView view={globalThis.atelierView}/>)
