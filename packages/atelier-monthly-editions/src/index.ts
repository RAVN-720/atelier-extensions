import { EDITION_CHIMES } from './chimes'
import { EDITIONS, EDITION_STYLE_LABELS, parsePinnedEdition } from './editions'
export function resolve(input: { calendarMonth: number; pinned: string | null }) {
  const pinned = parsePinnedEdition(input.pinned), month = pinned ?? input.calendarMonth
  return { installed: true, month, pinned, editions: EDITIONS.map((edition, index) => ({ ...edition, chime: EDITION_CHIMES[index] })), labels: EDITION_STYLE_LABELS, refreshMs: 60_000 }
}
export function activate(context: { features: { register(id: string, value: unknown): void } }): void {
  context.features.register('monthly-editions', { contractVersion: 1, resolve })
}
