import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Check, Images, Minus, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { CanvasImage, CanvasPage } from '../../../shared/contracts/canvas'
import { LoadingSkeleton } from '../../../../../../../view-ui/LoadingSkeleton'
import { textLang } from '../../../shared/stage-decision'
import { useCanvasImage } from '../../canvas/canvas-images'
import { mainBlock, pageLines } from '../../canvas/canvas-model'
import type { WorkspaceClient } from '../../transport'
import '../test-report.css'
import './canvas.css'

export const RESULT_LABEL = { get pass() { return uiText('通過') }, get fail() { return uiText('失敗') }, get not_run() { return uiText('沒測') } } as const
export function ResultMark({ result }: { result: 'pass' | 'fail' | 'not_run' }) {
  const Icon = result === 'pass' ? Check : result === 'fail' ? X : Minus
  return <span className="test-report-mark" data-result={result} role="img" aria-label={RESULT_LABEL[result]}><Icon size={11} strokeWidth={3.2} aria-hidden="true"/></span>
}

/** Every canvas looks the same: its title says what it holds. */
export const CanvasIcon = ({ size = 15 }: { size?: number }) => <Images size={size} aria-hidden="true"/>

/** Count of things to change. */
export function CountBadge({ count, label = msg`要改 ${count} 項` }: { count: number; label?: string }) {
  return count ? <em className="cv-n" role="img" aria-label={label}>{count}</em> : null
}

/** A page's small picture, read once it scrolls into view; a page without one shows its words. */
export function PageFace({ client, canvasId, page, eager = false }: { client: WorkspaceClient; canvasId: string; page: CanvasPage; eager?: boolean }) {
  const block = mainBlock(page)
  if (block?.image) return <ImageFace client={client} canvasId={canvasId} image={block.image} eager={eager}/>
  const text = pageLines(page).join('\n') || page.title
  return <span className="cv-face" data-text="true" lang={textLang(text)} aria-hidden="true">{text}</span>
}
export function ImageFace({ client, canvasId, image, eager = false }: { client: WorkspaceClient; canvasId: string; image: CanvasImage; eager?: boolean }) {
  useUiLocale()
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(eager || typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (visible || !ref.current) return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setVisible(true) }, { rootMargin: '300px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [visible])
  const { src, failed } = useCanvasImage(client, canvasId, image, 'preview', visible)
  return <span ref={ref} className="cv-face" aria-hidden="true">{src ? <img src={src} alt="" draggable={false}/> : failed ? null : <LoadingSkeleton compact label={uiText("縮圖")}/>}</span>
}

const PHONE = '(max-width: 719px)'
const subscribePhone = (listener: () => void) => {
  const query = window.matchMedia?.(PHONE)
  query?.addEventListener?.('change', listener)
  return () => query?.removeEventListener?.('change', listener)
}
export const usePhone = () => useSyncExternalStore(subscribePhone, () => window.matchMedia?.(PHONE).matches ?? false)

/** Typing in a field, or converting with an input method: page keys stay out of the way. */

export { useFullScreen } from '../../media/MediaSurface'

/** Stay mounted through the closing transition. */
export function useClosing(open: boolean, ms = 240): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  useEffect(() => {
    if (open || !mounted) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const timer = setTimeout(() => setMounted(false), reduced ? 0 : ms)
    return () => clearTimeout(timer)
  }, [open, mounted, ms])
  return { mounted: mounted || open, closing: mounted && !open }
}

/** A surface over the viewer takes the focus and gives it back to whatever opened it. */
export function useFocusInside(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null
    ref.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    // Unless something was focused on the way out.
    return () => { if (from?.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus({ preventScroll: true }) }
  }, [ref])
}
