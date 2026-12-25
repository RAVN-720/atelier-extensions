import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../view-ui/Overlay'
import { PageHeader } from '../../../../../../../view-ui/Layout'
import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'

let openSurfaces = 0
let previousOverflow = ''
/** All canvas and legacy adapters share one scroll owner, including their send sheet. */
export function useFullScreen(open = true) {
  useEffect(() => {
    if (!open) return
    if (openSurfaces++ === 0) { previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden' }
    document.dispatchEvent(new Event('atelier:image-preview-layout'))
    return () => {
      if (--openSurfaces === 0) document.body.style.overflow = previousOverflow
      document.dispatchEvent(new Event('atelier:image-preview-layout'))
    }
  }, [open])
}

export function isTopCanvasSurface(element: HTMLElement | null) {
  return [...document.querySelectorAll<HTMLElement>('[data-canvas-surface]')].filter(node => !node.hidden).at(-1) === element
}

/** The single full-screen owner. Content adapters keep their data and editing contracts. */
export function CanvasSurface({ children, rootRef, closeRef, label, className, closing = false, hidden = false, portal = true, style, returnFocus, onLayoutChange, phone }: {
  children: ReactNode
  rootRef: RefObject<HTMLDivElement | null>
  closeRef: RefObject<HTMLButtonElement | null>
  label: string
  className: string
  closing?: boolean
  hidden?: boolean
  portal?: boolean
  style?: CSSProperties
  returnFocus?: () => HTMLElement | null | undefined
  onLayoutChange?: () => void
  phone?: boolean
}) {
  const callbacks = useRef({ returnFocus, onLayoutChange })
  callbacks.current = { returnFocus, onLayoutChange }
  const initialFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  useFullScreen(!hidden && !closing)
  useEffect(() => {
    // A closing surface has already returned focus, but must not select a decision behind it.
    if (hidden || !closing) return
    const onKey = (event: KeyboardEvent) => {
      if (isTopCanvasSurface(rootRef.current) && /^\d$/.test(event.key)) event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [closing, hidden, rootRef])
  useEffect(() => {
    if (hidden || closing) return
    closeRef.current?.focus()
    callbacks.current.onLayoutChange?.()
    const element = rootRef.current
    return () => {
      const remaining = [...document.querySelectorAll<HTMLElement>('[data-canvas-surface]')].filter(node => node !== element && !node.hidden && !node.dataset.closing)
      // Removing a lower adapter must not move focus out of an active upper editor.
      if (!remaining.some(node => node.contains(document.activeElement))) {
        const above = remaining.at(-1)
        if (above) above.querySelector<HTMLElement>('button:not(:disabled), [tabindex="0"]')?.focus()
        else {
          const target = callbacks.current.returnFocus?.() ?? initialFocus.current
          if (target?.isConnected) target.focus()
        }
      }
      callbacks.current.onLayoutChange?.()
    }
  }, [hidden, closing, rootRef, closeRef])
  const body = <Dialog ref={rootRef} className={className} tabIndex={-1} data-canvas-surface="true" data-overlay-interactive-rect={closing || hidden ? undefined : 'true'}
    data-closing={closing || undefined} data-phone={phone || undefined} hidden={hidden} style={style} onClick={event => event.stopPropagation()} aria-modal="true" aria-label={label}>{children}</Dialog>
  return portal ? createPortal(body, document.body) : body
}

/** Common heading and page controls, with each adapter supplying only its nouns and content. */
export function CanvasHeader({ closeRef, onClose, closeLabel, title, subtitle, index, count, onGo, previousLabel = uiText('上一頁（←）'), nextLabel = uiText('下一頁（→）'), children }: {
  closeRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
  closeLabel: string
  title: ReactNode
  subtitle?: ReactNode
  index: number
  count: number
  onGo: (delta: number) => void
  previousLabel?: string
  nextLabel?: string
  children?: ReactNode
}) {
  useUiLocale()
  return <PageHeader className="test-report-viewer-head">
    <Pressable ref={closeRef} type="button" className="test-report-viewer-btn" aria-label={closeLabel} title={closeLabel} onClick={onClose}><X size={18}/></Pressable>
    <span className="test-report-viewer-divider" aria-hidden="true"/>
    <div className="test-report-viewer-heading">{subtitle && <small>{subtitle}</small>}<h2>{title}</h2></div>
    {count > 1 && <><span className="test-report-viewer-count" aria-label={msg`第 ${index + 1} 個，共 ${count} 個`}>{index + 1} / {count}</span>
      <Pressable type="button" className="test-report-viewer-btn" aria-label={previousLabel} title={previousLabel} disabled={index <= 0} onClick={() => onGo(-1)}><ChevronLeft size={18}/></Pressable>
      <Pressable type="button" className="test-report-viewer-btn" aria-label={nextLabel} title={nextLabel} disabled={index >= count - 1} onClick={() => onGo(1)}><ChevronRight size={18}/></Pressable></>}
    {children}
  </PageHeader>
}
