import { useLayoutEffect, useReducer, useRef } from 'react'

const rowId = row => row.id

// Only committed membership changes animate. The consumer owns the appearance
// of entering/leaving rows and must make departing content inert.
export function useAppend(rows, { scope, keyOf = rowId, duration = 220, leaving } = {}) {
  const last = useRef()
  const [, expire] = useReducer(n => n + 1, 0)
  const previous = last.current
  const now = performance.now()
  const live = new Set(rows.map(keyOf))
  const motions = new Map()
  const visible = rows.slice()
  if (previous && scope === previous.scope && duration > 0 && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    for (const [id, motion] of previous.motions) {
      if (motion.until > now && !leaving?.has(id) && live.has(id) === (motion.phase === 'enter')) motions.set(id, motion)
    }
    for (const id of live) {
      if (!previous.live.has(id) && !leaving?.has(id)) motions.set(id, { phase: 'enter', until: now + duration })
    }
    // Keep the outgoing row at its old index, even when a whole group vanishes.
    previous.visible.forEach((row, index) => {
      const id = keyOf(row)
      if (live.has(id) || previous.leaving?.has(id) || leaving?.has(id)) return
      if (previous.live.has(id)) motions.set(id, { phase: 'exit', until: now + duration })
      if (motions.has(id)) visible.splice(index, 0, row)
    })
  }
  useLayoutEffect(() => {
    last.current = { scope, live, motions, visible, leaving }
    if (!motions.size) return
    let next = Infinity
    for (const motion of motions.values()) next = Math.min(next, motion.until)
    const timer = setTimeout(expire, Math.max(0, Math.ceil(next - performance.now())))
    return () => clearTimeout(timer)
  })
  return { visible, phase: row => motions.get(keyOf(row))?.phase }
}
