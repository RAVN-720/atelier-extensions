import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LazyBoundary } from '../../../../../../../view-ui/LazyBoundary'

/**
 * The Glisse month's library material (glisse.kelvinzhang.com), mounted into
 * existing surfaces as decorative, aria-hidden layers. Controls stay the native
 * elements they are in every other month, so a style switch never remounts a
 * page, a draft or the focused control. The library loads on first use: other
 * months never fetch the chunk, inject its stylesheet or start its observers.
 */
type GlisseModule = typeof import('glisse')

let loading: Promise<GlisseModule> | null = null
let loaded: GlisseModule | null = null
function loadGlisse(): Promise<GlisseModule> {
  // A failed chunk is retried the next time the month asks for it.
  return loading ??= import('glisse').then(module => (loaded = module), error => { loading = null; throw error })
}

const OPAQUE_QUERIES = ['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)']
const opaquePreferred = () => typeof window.matchMedia === 'function' && OPAQUE_QUERIES.some(query => window.matchMedia(query).matches)
/** Glisse is drawn only for its month, with transparency allowed and the browser APIs its lenses fit with. */
const glisseShown = () => typeof document !== 'undefined'
  && document.documentElement.dataset.uiVariant === 'glisse'
  && typeof ResizeObserver === 'function'
  && !opaquePreferred()

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ui-variant'] })
  const queries = typeof window.matchMedia === 'function' ? OPAQUE_QUERIES.map(query => window.matchMedia(query)) : []
  for (const query of queries) query.addEventListener?.('change', listener)
  return () => {
    observer.disconnect()
    for (const query of queries) query.removeEventListener?.('change', listener)
  }
}

/** The library while the Glisse month is showing; null otherwise or until its chunk arrives. */
export function useGlisse(): GlisseModule | null {
  const shown = useSyncExternalStore(subscribe, glisseShown, () => false)
  const [module, setModule] = useState(loaded)
  useEffect(() => {
    if (!shown || module) return
    let live = true
    // A failed chunk leaves the glass treatment underneath in place.
    loadGlisse().then(next => { if (live) setModule(next) }, () => {})
    return () => { live = false }
  }, [shown, module])
  return shown ? module : null
}

/**
 * Glisse glass behind a surface's own content (a header). It stays under the
 * host's visible box while the host scrolls.
 */
export function GlisseSurface() {
  const glisse = useGlisse()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const layer = ref.current
    const host = layer?.parentElement
    if (!layer || !host) return
    const follow = () => { layer.style.translate = host.scrollLeft || host.scrollTop ? `${host.scrollLeft}px ${host.scrollTop}px` : '' }
    follow()
    host.addEventListener('scroll', follow, { passive: true })
    return () => host.removeEventListener('scroll', follow)
  }, [glisse])
  if (!glisse) return null
  return <LazyBoundary fallback={null}><glisse.Glass ref={ref} className="glisse-surface" aria-hidden="true"/></LazyBoundary>
}

interface Box { x: number; y: number; width: number; height: number }
const TRAVEL_MS = 220
const motionReduced = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * A Glisse lens under the selected control of a group (`selector` is matched
 * against the group's children; the group is the lens's offset parent). It
 * reads selection from the DOM the group already renders and travels when the
 * selection moves to another control; a layout change of the same control
 * (a background refresh reflowing the group) moves it at once.
 *
 * The lens takes its final size at once and travels on `translate`/`scale`
 * only: Glisse refits its optics on every size it sees and keeps each one, so
 * animating width would grow its caches by a filter per frame. A new
 * selection mid-flight starts from where the lens is drawn, so it reverses.
 */
export function GlisseSelectionLens({ selector }: { selector: string }) {
  const glisse = useGlisse()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const lens = ref.current
    const group = lens?.parentElement
    if (!lens || !group) return
    let selected: HTMLElement | null = null
    let shown: Box | null = null
    let travel: Animation | null = null
    const reducedMotion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
    const stopReducedMotion = () => {
      if (!reducedMotion?.matches) return
      travel?.cancel()
      travel = null
    }
    reducedMotion?.addEventListener?.('change', stopReducedMotion)
    const resize = new ResizeObserver(() => place())
    /** Where the lens is drawn now, in the group's coordinates. */
    function drawn(): Box | null {
      if (!travel || travel.playState !== 'running') return shown
      const own = lens!.getBoundingClientRect(), frame = group!.getBoundingClientRect()
      return { x: own.left - frame.left - group!.clientLeft + group!.scrollLeft, y: own.top - frame.top - group!.clientTop + group!.scrollTop, width: own.width, height: own.height }
    }
    function place() {
      const next = [...group!.children].find((child): child is HTMLElement => child instanceof HTMLElement && child.matches(selector)) ?? null
      if (!next || !next.offsetWidth || !next.offsetHeight) {
        travel?.cancel(); travel = null
        delete lens!.dataset.placed
        if (selected) resize.unobserve(selected)
        selected = null
        shown = null
        return
      }
      const box: Box = { x: next.offsetLeft, y: next.offsetTop, width: next.offsetWidth, height: next.offsetHeight }
      if (next === selected && shown && box.x === shown.x && box.y === shown.y && box.width === shown.width && box.height === shown.height) return
      // Only a new selection travels; the same control reflowing moves at once.
      const from = selected && next !== selected && !motionReduced() && typeof lens!.animate === 'function' ? drawn() : null
      travel?.cancel(); travel = null
      if (next !== selected) {
        if (selected) resize.unobserve(selected)
        resize.observe(next)
        selected = next
      }
      shown = box
      lens!.style.width = `${box.width}px`
      lens!.style.height = `${box.height}px`
      lens!.style.translate = `${box.x}px ${box.y}px`
      lens!.dataset.placed = ''
      if (!from) return
      const ease = getComputedStyle(lens!).getPropertyValue('--ease').trim() || 'ease-out'
      travel = lens!.animate([
        { translate: `${from.x}px ${from.y}px`, scale: `${from.width / box.width} ${from.height / box.height}` },
        { translate: `${box.x}px ${box.y}px`, scale: '1 1' }
      ], { duration: TRAVEL_MS, easing: ease })
    }
    const mutations = new MutationObserver(place)
    mutations.observe(group, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current', 'aria-pressed'] })
    resize.observe(group)
    place()
    return () => {
      travel?.cancel()
      reducedMotion?.removeEventListener?.('change', stopReducedMotion)
      mutations.disconnect()
      resize.disconnect()
    }
  }, [glisse, selector])
  if (!glisse) return null
  return <LazyBoundary fallback={null}><glisse.Glass ref={ref} className="glisse-lens" aria-hidden="true"/></LazyBoundary>
}
