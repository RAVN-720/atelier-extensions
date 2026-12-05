import { createRoot } from 'react-dom/client'
import { DesignMocksPanel } from './DesignMocks'
import type { ViewBridge } from './bridge'
import './design-mocks.css'

declare global {
  var atelierView: ViewBridge
}

const root = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))
createRoot(root).render(<DesignMocksPanel view={globalThis.atelierView}/>)
