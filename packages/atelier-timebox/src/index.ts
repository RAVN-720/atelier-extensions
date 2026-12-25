import { migrateTimebox } from './shared/timebox-rules'
import type { TimeboxHost } from './main/host'
import { createTimeboxRuntime } from './runtime'
import { setTimeZone } from './shared/timebox-time'

interface TimeboxContext {
  features: { register(id: string, implementation: object): void }
  /** The host's IANA zone (extension API 1.17); older hosts leave the process's zone. */
  timeZone?(): string
}

function createTimeboxService(host: TimeboxHost) {
  const { handlers, store, calendar } = createTimeboxRuntime(host)
  return {
    handlers,
    readSettings: store.readTimeboxSettings,
    calendarSourceKind: () => calendar.timeboxCalendarSource().kind
  }
}

export function activate(context: TimeboxContext) {
  const hostZone = () => typeof context.timeZone === 'function' ? context.timeZone() : undefined
  setTimeZone(hostZone())
  context.features.register('timebox', Object.freeze({
    migrateTimebox,
    // Core creates the service without a context, so it reads the zone through the activation's.
    createTimeboxService(host: TimeboxHost) {
      setTimeZone(hostZone())
      return createTimeboxService(host)
    }
  }))
}
