/** A page someone asked to see (a test report row): the board of its canvas brings it to the middle once it is on screen. */
type Focus = { canvasId: string; pageId: string } | null
let focus: Focus = null
const listeners = new Set<() => void>()
const emit = () => { for (const listener of [...listeners]) listener() }
export const boardFocus = {
  get: () => focus,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  set: (next: NonNullable<Focus>) => { focus = next; emit() },
  clear: () => { if (focus) { focus = null; emit() } }
}
