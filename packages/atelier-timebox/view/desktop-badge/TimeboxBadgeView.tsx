import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import { Calendar } from 'lucide-react'
import type { ExternalViewBridge as ViewBridge } from '../../../../view-ui/bridge'
import { useViewClient } from '../client/transport'
import { useTimeboxCommands, useTimeboxNow } from '../client/useTimebox'
import { TimeboxBadge, type BadgeMode } from './TimeboxBadge'
import '../controls/form-controls.css'
import '../panel.css'
import './badge.css'

export function TimeboxBadgeView({ view }: { view: ViewBridge }) {
  useUiLocale()
  const { client, state } = useViewClient(view)
  const { now, clock, error } = useTimeboxNow(client)
  const commands = useTimeboxCommands(client)
  const [mode, setMode] = useState<BadgeMode>('auto')
  const surface = useRef<HTMLDivElement>(null)
  const lastMode = useRef<BadgeMode>('auto')
  const previousOpen = useRef(false)
  const open = state.params.calendarOpen === 'true'
  const blockId = now?.block?.id
  useEffect(() => { setMode('auto') }, [blockId])
  useEffect(() => {
    if (previousOpen.current && !open) setMode(current => current === 'actions' ? 'auto' : current)
    previousOpen.current = open
  }, [open])
  useEffect(() => {
    if (mode === 'auto' && lastMode.current !== 'auto' && document.activeElement === document.body) {
      surface.current?.querySelector('button')?.focus({ preventScroll: true })
    }
    lastMode.current = mode
  }, [mode])
  const calendar = () => view.emit('calendar')
  return <div className="tbh-hosted" ref={surface} onKeyDown={event => {
    if (open && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) calendar()
  }}>
    {now ? <TimeboxBadge client={client} now={now} at={clock} mode={mode} onMode={setMode} commands={commands}
      onComplete={block => { void commands.run('timebox.complete', { blockId: block.id }).then(result => { if (result) setMode('auto') }) }}
      onExtend={(block, minutes) => { view.emit('replan', { kind: 'extend', blockId: block.id, minutes }); setMode('auto') }}
      onReport={async text => { view.emit('replan', { kind: 'report', text }); setMode('auto'); return true }}
      onStartNext={() => { void commands.run('timebox.startNext', undefined) }}
      onPullFragment={fragment => { void commands.run('timebox.pullFragment', { fragmentId: fragment.id }) }}
      onOpenCalendar={calendar} calendarOpen={open}/> :
      <Pressable type="button" className="tbh-pill" aria-expanded={open} aria-label={uiText("今天的行事曆")} data-offline={Boolean(error) || undefined} onClick={calendar}><Calendar size={16} aria-hidden="true"/><span>{error ? uiText('連不上主機') : uiText('今天的行事曆')}</span></Pressable>}
  </div>
}
