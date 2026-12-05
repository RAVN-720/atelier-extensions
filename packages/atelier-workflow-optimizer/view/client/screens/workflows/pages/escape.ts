import { useEffect, useRef } from 'react'

/** What Escape closes, from the innermost out. */
export const ESCAPE = { page: 0, prompt: 1, card: 2, rewrite: 3, sheet: 4 } as const
interface Layer { level: number; close: () => void }
const layers: Layer[] = []

/** Registers what Escape closes while `on`. The page listens for the whole document: focus may be anywhere in it, or nowhere. */
export function useEscape(level: number, on: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!on) return
    const layer: Layer = { level, close: () => latest.current() }
    layers.push(layer)
    return () => { layers.splice(layers.indexOf(layer), 1) }
  }, [level, on])
}

/** An open menu closes itself. */
const MENU = '.ui-menu, [role="listbox"]'
export function useEscapeKey(active: boolean, page: () => HTMLElement | null): void {
  const surface = useRef(page)
  surface.current = page
  useEffect(() => {
    if (!active) return
    const press = (event: KeyboardEvent) => {
      const node = surface.current(), at = event.target instanceof Element ? event.target : null
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented || !node) return
      if (at && at !== document.body && at !== document.documentElement && !node.contains(at)) return
      if (node.querySelector(MENU) || at?.closest(MENU)) return
      const top = layers.reduce<Layer | null>((best, layer) => !best || layer.level >= best.level ? layer : best, null)
      if (!top) return
      event.preventDefault()
      event.stopPropagation()
      top.close()
    }
    document.addEventListener('keydown', press, true)
    return () => document.removeEventListener('keydown', press, true)
  }, [active])
}
