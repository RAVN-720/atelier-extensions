import { createTimeboxCalendar } from './main/timebox-calendar'
import { createTimeboxHandlers } from './main/timebox-handlers'
import { createTimeboxScheduleRules } from './main/timebox-schedule-rules'
import { createTimeboxSources } from './main/timebox-sources'
import { createTimeboxStore } from './main/timebox-store'
import { createTimeboxCommands } from './main/timebox'
import type { TimeboxHost } from './main/host'

export function createTimeboxRuntime(host: TimeboxHost) {
  const store = createTimeboxStore(host)
  store.migrateScheduleRuleAuthors()
  const sources = createTimeboxSources(host.observations, store)
  const calendar = createTimeboxCalendar(host, store)
  const rules = createTimeboxScheduleRules(host, store)
  const commands = createTimeboxCommands(host, store, sources, calendar, rules)
  const handlers = createTimeboxHandlers(host, commands, store, rules)
  return { handlers, store, rules, calendar, commands }
}
