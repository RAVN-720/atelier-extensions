import { createRoot } from 'react-dom/client'
import { bridge } from './bridge'
import { ProjectsWorkbench } from './ProjectsWorkbench'
import './project-timeline-view.css'

const target = document.getElementById('root')
if (target && bridge) {
  const root = createRoot(target), host = bridge
  host.onState(state => {
    // The host sets its theme variables before each state; the dark palette keys off this attribute.
    const scheme = getComputedStyle(document.documentElement).getPropertyValue('--atelier-color-scheme').trim()
    document.documentElement.dataset.theme = scheme === 'dark' ? 'dark' : 'light'
    root.render(<ProjectsWorkbench host={host} state={state}/>)
  })
}
