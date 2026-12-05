import { createRoot } from 'react-dom/client'
import { bridge } from './bridge'
import { InspirationRound } from './Round'
import './theme.css'
import './inspiration.css'

const target = document.getElementById('root')
if (target && bridge) {
  const root = createRoot(target), host = bridge
  host.onState(state => root.render(<InspirationRound host={host} state={state}/>))
}
