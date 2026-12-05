import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Keep one focused textarea while the surrounding composer changes layout. */
export function useComposerLayout(form: RefObject<HTMLFormElement | null>, input: RefObject<HTMLTextAreaElement | null>, value: string, expanded: boolean) {
  const resize = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const surface = form.current, textarea = input.current
    if (!surface || !textarea) return
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let animation: Animation | undefined, height = 0, width = 0
    const stop = () => { animation?.cancel(); animation = undefined }
    const measure = () => {
      const from = animation ? surface.getBoundingClientRect().height : height
      stop()
      // Measure content, including wrapping after the toolbar moves below it.
      textarea.style.height = '0px'
      textarea.style.height = `${textarea.scrollHeight}px`
      height = surface.getBoundingClientRect().height
      if (from && from !== height && !motion.matches && surface.animate) {
        const active = surface.animate([{ height: `${from}px` }, { height: `${height}px` }], {
          duration: 200, easing: 'cubic-bezier(.2,.85,.25,1)'
        })
        animation = active
        void active.finished.then(() => { if (animation === active) stop() }).catch(() => {})
      }
    }
    resize.current = measure
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const next = textarea.getBoundingClientRect().width
      if (next !== width) { width = next; measure() }
    })
    observer?.observe(textarea)
    const preference = () => { if (motion.matches) stop() }
    motion.addEventListener('change', preference)
    window.addEventListener('resize', measure)
    return () => {
      stop(); observer?.disconnect(); resize.current = () => {}
      motion.removeEventListener('change', preference)
      window.removeEventListener('resize', measure)
    }
  }, [form, input])
  useLayoutEffect(() => resize.current(), [value, expanded])
}
