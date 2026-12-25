import { policy } from '../../../tools/feature-host.mjs'
import moduleBytes from './policy.json'
import catalog from '../src/editions.json'

const { digit, refresh_ms } = policy(moduleBytes)
export function resolve(input) {
  const text = input.pinned == null ? '' : String(input.pinned)
  let value = -2
  for (let i = 0; i < text.length && value !== -1; i++) value = digit(value, text.charCodeAt(i))
  const pinned = value < 0 ? null : value
  return { installed: true, month: pinned ?? input.calendarMonth, pinned, editions: catalog.editions.map(entry => ({ ...entry })), labels: catalog.labels, refreshMs: refresh_ms() }
}
export function activate(context) { context.features.register('monthly-editions', { contractVersion: 1, resolve }) }
