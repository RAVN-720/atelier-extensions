import { createRoot } from 'react-dom/client'
import { GrowthView } from './GrowthView'
import type { GrowthBridge } from './context'
import './growth.css'
declare global { var atelierView:GrowthBridge }
createRoot(document.getElementById('root')??document.body.appendChild(document.createElement('div'))).render(<GrowthView view={globalThis.atelierView}/> )
