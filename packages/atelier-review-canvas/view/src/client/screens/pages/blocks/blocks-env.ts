import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react'
import type { CanvasStore } from '../../../canvas/canvas-store'
import type { PageEdits } from './page-edits'

/** Page widths the layouts switch at: below 700 every block stacks; at 960 the long-form TOC appears. */
export type PageSize = 'narrow' | 'mid' | 'wide'
export const sizeOf = (width: number): PageSize => width >= 960 ? 'wide' : width >= 700 ? 'mid' : 'narrow'

export interface BlocksEnv {
  store: CanvasStore
  canvasId: string
  edits: PageEdits
  /** The revision on screen. */
  rev: number
  size: PageSize
  onFile: (path: string) => void
}
export const BlocksContext = createContext<BlocksEnv | null>(null)
export const useBlocksEnv = () => {
  const env = useContext(BlocksContext)
  if (!env) throw new Error('BlocksContext missing')
  return env
}

/** An element's width, read before the first paint and on every resize. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => { for (const entry of entries) setWidth(entry.contentRect.width) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** Words for screen readers only, beside a mark that is a symbol or a colour. */
export const HIDDEN = 'bk-sr'
