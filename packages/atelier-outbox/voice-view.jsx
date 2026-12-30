import { createRoot } from 'react-dom/client'
import '../../view-ui/Settings'
import './base.css'
import { Voice } from './voice'
import './voice-page.css'

const call = (method, args = {}) => globalThis.atelierView.call('atelier-outbox.' + method, args)
createRoot(document.getElementById('root')).render(<Voice call={call}/>)
