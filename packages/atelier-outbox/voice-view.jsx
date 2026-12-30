import { createRoot } from 'react-dom/client'
import './base.css'
import { Voice } from './voice'

const call = (method, args = {}) => globalThis.atelierView.call('atelier-outbox.' + method, args)
createRoot(document.getElementById('root')).render(<Voice call={call}/>)
