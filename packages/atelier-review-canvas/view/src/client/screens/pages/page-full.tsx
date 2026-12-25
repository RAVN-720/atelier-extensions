import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../view-ui/Overlay'
import { PageHeader } from '../../../../../../../view-ui/Layout'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

/** Whether a page is full screen: the view asks the host for more room meanwhile. */
let fullOpen = false
const fullListeners = new Set<() => void>()
export const pageFull = {
  get: () => fullOpen,
  subscribe: (listener: () => void) => { fullListeners.add(listener); return () => { fullListeners.delete(listener) } }
}
const setPageFull = (open: boolean) => { if (fullOpen === open) return; fullOpen = open; for (const listener of fullListeners) listener() }

/** 全螢幕 for a page whose content takes the panel: the layer it covers, and Esc to close it. */
export function usePageFull({ escape = true }: { /** Esc closes it; off when the content uses Esc itself (the drawing editor). */ escape?: boolean } = {}) {
  const [full, setFull] = useState<HTMLElement | null>(null)
  useEffect(() => { setPageFull(!!full); return () => setPageFull(false) }, [full])
  const [layer, setLayer] = useState<Element | null>(null)
  const open = useCallback((from: HTMLElement) => { setLayer(from.closest('.mobile-shell') ?? document.body); setFull(from) }, [])
  const close = useCallback(() => { setFull(from => { if (from?.isConnected) from.focus({ preventScroll: true }); return null }) }, [])
  // Over the whole document the page under the layer keeps its place: it does not scroll meanwhile, and
  // closing returns to where the reader was even after the host has resized the view back.
  useEffect(() => {
    if (!full || layer !== document.body) return
    const root = document.documentElement, overflow = root.style.overflow, at = window.scrollY
    root.style.overflow = 'hidden'
    return () => {
      root.style.overflow = overflow
      const back = () => window.scrollTo(0, at)
      back()
      window.addEventListener('resize', back)
      setTimeout(() => window.removeEventListener('resize', back), 1500)
    }
  }, [full, layer])
  useEffect(() => {
    if (!full || !escape) return
    // Esc inside words being edited or a popover on the page is theirs (and never mid-composition).
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing && !(event.target as Element | null)?.closest?.('[data-editing], .bk-pop')) { event.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [full, close, escape])
  return { isOpen: !!full && !!layer, layer, open, close }
}
export function FullLayer({ title, layer, onClose, children, escape = true, actions, focusClose = true }: {
  title: string; layer: Element; onClose: () => void; children: ReactNode; escape?: boolean
  /** Controls beside the title (a diagram's 交給 agent). */
  actions?: ReactNode
  /** The close button takes focus on open; off when the content takes it (the drawing editor). */
  focusClose?: boolean
}) {
  useUiLocale()
  return createPortal(<Dialog className="task-page-full" data-whole={layer === document.body || undefined} aria-modal="true" aria-label={title}>
    <PageHeader className="task-page-full-head">
      <h2>{title}</h2>
      {actions}
      <Button variant="icon" type="button" aria-label={uiText("關閉全螢幕")} title={escape ? uiText('關閉全螢幕（Esc）') : uiText('關閉全螢幕')} autoFocus={focusClose} onClick={onClose}><X size={18}/></Button>
    </PageHeader>
    {children}
  </Dialog>, layer)
}
