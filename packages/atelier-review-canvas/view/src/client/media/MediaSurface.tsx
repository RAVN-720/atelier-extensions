import { Dialog } from '../../../../../../view-ui/Overlay'
import { useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

let openSurfaces = 0
let previousOverflow = ''
/** Every full-screen media surface (canvas, report, gallery, send sheet) shares one scroll owner. */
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

export function isTopMediaSurface(element: HTMLElement | null) {
  return [...document.querySelectorAll<HTMLElement>('[data-media-surface]')].filter(node => !node.hidden).at(-1) === element
}

/** The single full-screen owner. Content adapters keep their data and editing contracts. */
export function MediaSurface({ children, rootRef, closeRef, label, className, closing = false, hidden = false, portal = true, style, returnFocus, onLayoutChange, phone }: {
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
      if (isTopMediaSurface(rootRef.current) && /^\d$/.test(event.key)) event.stopPropagation()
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
      const remaining = [...document.querySelectorAll<HTMLElement>('[data-media-surface]')].filter(node => node !== element && !node.hidden && !node.dataset.closing)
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
  const body = <Dialog ref={rootRef} className={className} tabIndex={-1} data-media-surface="true" data-overlay-interactive-rect={closing || hidden ? undefined : 'true'}
    data-closing={closing || undefined} data-phone={phone || undefined} hidden={hidden} style={style} onClick={event => event.stopPropagation()} aria-modal="true" aria-label={label}>{children}</Dialog>
  return portal ? createPortal(body, document.body) : body
}
