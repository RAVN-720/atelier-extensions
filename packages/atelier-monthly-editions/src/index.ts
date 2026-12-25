import catalog from './editions.json'
const pinPattern = new RegExp(catalog.pins)
export function resolve(input: { calendarMonth: number; pinned: string | null }) {
  const pinned = input.pinned != null && pinPattern.test(input.pinned) ? Number(input.pinned) : null
  const month = pinned ?? input.calendarMonth
  return { installed: true, month, pinned, editions: catalog.editions.map(edition => ({ ...edition })), labels: catalog.labels, refreshMs: 60_000 }
}
export function activate(context: { features: { register(id: string, value: unknown): void } }): void {
  context.features.register('monthly-editions', { contractVersion: 1, resolve })
}
