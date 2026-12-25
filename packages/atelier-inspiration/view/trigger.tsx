import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Sparkles } from 'lucide-react'
import { bridge, type ViewBridge, type ViewState } from './bridge'
import { finishRound, ROUND_COOLDOWN_MS, useSchedule } from './useSchedule'
import './theme.css'
import './trigger.css'

export function Trigger({ host, state, now = Date.now }: { host: ViewBridge; state: ViewState; now?: () => number }) {
  useUiLocale()
  const open = state.params.open === 'true'
  const wasOpen = useRef(open)
  const closing = wasOpen.current && !open
  const [settling, setSettling] = useState(false)
  const { ready, available } = useSchedule(host, state.active, now)
  useEffect(() => {
    if (wasOpen.current && !open) {
      const at = now()
      setSettling(true)
      void finishRound(host, at, at + ROUND_COOLDOWN_MS, false, true).catch(() => {}).finally(() => setSettling(false))
    }
    wasOpen.current = open
  }, [host, now, open])
  useEffect(() => {
    if (open && ready && !available) host.emit('dismiss')
  }, [host, open, ready, available])
  if (!ready || !available || closing || settling) return null
  const label = uiText('靈感：抽一件現在可以做的小事')
  return <Pressable type="button" className="inspiration-trigger" data-active={open || undefined}
    aria-expanded={open} aria-label={label} title={label}
    onClick={() => host.emit(open ? 'dismiss' : 'open')}
    onKeyDown={event => {
      if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        host.emit('dismiss')
      }
    }}>
    <Sparkles size={15} aria-hidden="true"/>
    {!open && <i className="inspiration-badge" aria-hidden="true"/>}
  </Pressable>
}

const target = document.getElementById('root')
if (target && bridge) {
  const root = createRoot(target), host = bridge
  host.onState(state => root.render(<Trigger host={host} state={state}/>))
}
