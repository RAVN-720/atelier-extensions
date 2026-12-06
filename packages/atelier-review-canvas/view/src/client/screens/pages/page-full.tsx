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
  useEffect(() => {
    if (!full || !escape) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [full, close, escape])
  return { isOpen: !!full && !!layer, layer, open, close }
}
export function FullLayer({ title, layer, onClose, children, escape = true }: { title: string; layer: Element; onClose: () => void; children: ReactNode; escape?: boolean }) {
  return createPortal(<div className="task-page-full" role="dialog" aria-modal="true" aria-label={title}>
    <header className="task-page-full-head">
      <h2>{title}</h2>
      <button type="button" className="btn icon-btn" aria-label="關閉全螢幕" title={escape ? '關閉全螢幕（Esc）' : '關閉全螢幕'} autoFocus onClick={onClose}><X size={18}/></button>
    </header>
    {children}
  </div>, layer)
}
