import assert from 'node:assert/strict'
import test from 'node:test'
import Database from 'better-sqlite3'
import * as operators from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import './verify-archive.mjs'
import entry from './index.cjs'

// Only tables accessed by the old host's synchronous mount and settings call.
const tables = {
  timeboxScheduleRules: sqliteTable('timebox_schedule_rules', { author: text('author') }),
  timeboxSettings: sqliteTable('timebox_settings', {
    id: text('id').primaryKey(), workStart: integer('work_start'), workEnd: integer('work_end'),
    lunchStart: integer('lunch_start'), lunchEnd: integer('lunch_end'), bufferMinutes: integer('buffer_minutes'),
    splitMinutes: integer('split_minutes'), restAfterMinutes: integer('rest_after_minutes'),
    restMinutes: integer('rest_minutes'), updatedAt: integer('updated_at')
  })
}

test('the archived package still mounts synchronously with legacy host bindings', async t => {
  const client = new Database(':memory:')
  t.after(() => client.close())
  const database = drizzle(client, { schema: tables })
  let feature
  entry.activate({ timeZone: () => 'UTC', features: { register(id, implementation) {
    assert.equal(id, 'timebox')
    assert.equal(feature, undefined)
    feature = implementation
  } } })
  const mount = client.transaction(() => {
    assert.equal(feature.migrateTimebox(client), undefined)
    return feature.createTimeboxService({
      storage: { database: () => database, operators, tables },
      observations: {}, calendarProviderIds: () => [], internalCalendarSource: { kind: 'internal' },
      ValidationError: Error
    })
  })
  const service = mount.immediate()
  assert.equal(service.calendarSourceKind(), 'internal')
  for (const name of [
    'planningDraft', 'commitPlan', 'day', 'now', 'complete', 'extend', 'report', 'applyReplan',
    'discardReplan', 'startNext', 'pullFragment', 'reclassify', 'guessItem', 'dayView',
    'addItem', 'resizeBlock', 'removeBlock', 'scheduleRules', 'saveScheduleRule', 'removeScheduleRule', 'saveSettings'
  ]) assert.equal(typeof service.handlers['timebox.' + name], 'function', name)
  const settings = { ...service.readSettings(), bufferMinutes: 20 }
  await service.handlers['timebox.saveSettings'](settings)
  assert.deepEqual(mount.immediate().readSettings(), settings)
})
