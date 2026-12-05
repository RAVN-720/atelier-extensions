'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { activate, createRoutineService, createRoutineStore, createRoutineProjections, migrateRoutines } = require('..')
const time = require('../dist/time.js')
const { MORNING } = require('./fixtures/morning.cjs')

const TODAY = '2026-11-10'
const YESTERDAY = '2026-11-09'
const timeOn = date => new Date(date + 'T07:30:00').getTime()
class ValidationError extends Error {}

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = timeOn(TODAY), opened = 0
  const events = []
  const database = () => { opened++; return db }
  const methods = createRoutineService({
    database,
    broadcast: (name, payload) => events.push([name, payload]),
    now: () => now,
    ValidationError
  })
  return { db, methods, events, database, openCount: () => opened, tick: () => now++, store: createRoutineStore(database) }
}

test('reopens and edits a persisted legacy routine while retaining earlier runs and reminder receipts', t => {
  const { db, methods, store, events, openCount } = fixture(t)
  assert.equal(openCount(), 0)
  db.exec(readFileSync(join(__dirname, 'fixtures', 'legacy-routines.sql'), 'utf8'))
  const { title, status, sourceChatId, ...body } = MORNING
  const id = 'routine-legacy', createdAt = timeOn('2026-11-02'), firstRun = timeOn(YESTERDAY)
  db.prepare('INSERT INTO routines VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, title, status, JSON.stringify(body), sourceChatId, 'agent', createdAt, createdAt
  )
  db.prepare('INSERT INTO routine_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, YESTERDAY, '["light"]', JSON.stringify({ light: firstRun }), '[]', firstRun, firstRun + 1000, 4, firstRun + 1000
  )
  db.prepare('INSERT INTO routine_reminders VALUES (?, ?, ?)').run(id, YESTERDAY, firstRun)
  const savedRun = db.prepare('SELECT * FROM routine_runs WHERE routine_id = ? AND date = ?').get(id, YESTERDAY)
  migrateRoutines(db)
  migrateRoutines(db)
  assert.equal(openCount(), 0)

  assert.deepEqual(methods['routine.list']({ status, chatId: sourceChatId }).map(r => [r.id, r.createdAt]), [[id, createdAt]])
  const old = methods['routine.day']({ routineId: id, date: YESTERDAY })
  assert.equal(old.run.energy, 4)
  assert.equal(old.run.finishedAt, firstRun + 1000)
  assert.equal(old.run.steps.find(step => step.id === 'main').interval.rounds, 3)
  assert.equal(old.streak, 1)
  assert.equal(store.claimDesktopReminder(id, YESTERDAY, timeOn(TODAY)), false)
  assert.equal(store.claimDesktopReminder(id, TODAY, timeOn(TODAY)), true)
  assert.equal(store.claimDesktopReminder(id, TODAY, timeOn(TODAY)), false)

  const today = methods['routine.check']({ routineId: id, date: TODAY, itemId: 'light', done: true })
  assert.deepEqual(today.run.checked, ['light'])
  assert.equal(today.run.startedAt, timeOn(TODAY))
  assert.deepEqual(db.prepare('SELECT * FROM routine_runs WHERE routine_id = ? AND date = ?').get(id, YESTERDAY), savedRun)
  assert.deepEqual(events, [['routine:changed', { routineId: id, date: TODAY }], ['timebox:changed', { date: TODAY }]])
})

test('uses the same RPC IDs, proposal and archive semantics, and stable ordering', t => {
  const { db, methods, events, tick } = fixture(t)
  migrateRoutines(db)
  const first = methods['routine.save']({ routine: { ...MORNING, status: 'proposed' } })
  tick()
  const second = methods['routine.save']({ routine: { ...MORNING, startMinute: 420, sourceChatId: 'another-chat' }, author: 'user' })
  assert.match(first.id, /^routine-[0-9a-f-]{36}$/)
  assert.equal(second.author, 'user')
  assert.deepEqual(methods['routine.list']().map(r => r.id), [first.id, second.id])
  assert.deepEqual(methods['routine.list']({ chatId: MORNING.sourceChatId }).map(r => r.id), [first.id])
  assert.deepEqual(methods['routine.today']().map(day => day.routine.id), [second.id])
  assert.throws(() => methods['routine.check']({ routineId: first.id, date: TODAY, itemId: 'light', done: true }), ValidationError)

  tick()
  const accepted = methods['routine.accept']({ id: first.id })
  assert.equal(accepted.status, 'active')
  assert.deepEqual(methods['routine.accept']({ id: first.id }), accepted)
  assert.deepEqual(methods['routine.today']().map(day => day.routine.id), [second.id, first.id])
  tick()
  const edited = methods['routine.save']({ id: first.id, routine: { ...MORNING, title: 'Updated routine' } })
  assert.equal(edited.id, first.id)
  assert.equal(edited.createdAt, first.createdAt)
  assert.ok(edited.updatedAt > first.updatedAt)
  const finished = methods['routine.complete']({ routineId: first.id, date: TODAY }).run.finishedAt
  tick()
  assert.equal(methods['routine.archive']({ id: first.id }).status, 'archived')
  assert.throws(() => methods['routine.accept']({ id: first.id }), ValidationError)
  assert.equal(methods['routine.day']({ routineId: first.id }).run.finishedAt, finished)

  assert.equal(events.length, 12)
  for (let i = 0; i < events.length; i += 2) {
    assert.equal(events[i][0], 'routine:changed')
    assert.deepEqual(events[i + 1], ['timebox:changed', { date: TODAY }])
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM routines').get().count, 2)
})

test('validates dates and persists only edits to the intended occurrence', t => {
  const { db, methods, events } = fixture(t)
  migrateRoutines(db)
  const monday = { ...MORNING, repeat: { freq: 'weekly', interval: 1, weekdays: [1], ends: { kind: 'never' } } }
  const { id } = methods['routine.save']({ routine: monday })
  events.length = 0
  const edit = date => methods['routine.check']({ routineId: id, date, itemId: 'light', done: true })
  for (const date of ['2026-11-16', TODAY, '2026-02-31']) assert.throws(() => edit(date), ValidationError)
  assert.deepEqual(events, [])
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM routine_runs').get().count, 0)

  const draft = { routineId: id, date: YESTERDAY }
  edit(YESTERDAY)
  methods['routine.finishStep']({ ...draft, stepId: 'warm' })
  methods['routine.skipStep']({ ...draft, stepId: 'main' })
  const run = methods['routine.rateEnergy']({ ...draft, energy: 5 }).run
  assert.equal(run.energy, 5)
  assert.deepEqual(run.checked, ['light', 'warm-1', 'warm-2'])
  assert.equal(run.stepStates.main, 'skipped')
  assert.deepEqual(JSON.parse(db.prepare('SELECT skipped_json FROM routine_runs').get().skipped_json), ['main'])
  assert.equal(db.prepare('SELECT date FROM routine_runs').get().date, YESTERDAY)
  assert.ok(events.every(([, payload]) => payload.date === YESTERDAY))
})

test('declares and registers the daemon feature with the standard manifest', () => {
  const manifest = require('../package.json')
  const registrations = []
  activate({ features: { register: (...args) => registrations.push(args) } })
  assert.equal(manifest.engines.atelier, '^1.17.0')
  assert.equal(time.timeZone(), null)
  assert.deepEqual(manifest.contributes.features, ['routines'])
  assert.deepEqual(registrations, [[
    'routines', { createRoutineService, createRoutineStore, migrateRoutines, createRoutineProjections }
  ]])
})

test("reads and moves an author stored under the user's former name to user, once, on the service's first use", t => {
  const { db, methods, database, openCount } = fixture(t)
  migrateRoutines(db)
  const { title, status, sourceChatId, ...body } = MORNING
  const insert = db.prepare('INSERT INTO routines VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  insert.run('routine-old', title, status, JSON.stringify(body), sourceChatId, 'legacy-owner', 1, 1)
  insert.run('routine-agent', title, status, JSON.stringify(body), sourceChatId, 'agent', 2, 2)
  assert.deepEqual(createRoutineStore(database).listRoutines().map(r => [r.id, r.author]), [['routine-old', 'user'], ['routine-agent', 'agent']])
  const stored = () => db.prepare('SELECT id, author, updated_at FROM routines ORDER BY created_at').all().map(row => ({ ...row }))
  assert.equal(stored()[0].author, 'legacy-owner')
  const opened = openCount()
  assert.deepEqual(methods['routine.list']().map(r => [r.id, r.author]), [['routine-old', 'user'], ['routine-agent', 'agent']])
  assert.ok(openCount() > opened)
  const migrated = stored()
  assert.deepEqual(migrated, [{ id: 'routine-old', author: 'user', updated_at: 1 }, { id: 'routine-agent', author: 'agent', updated_at: 2 }])
  createRoutineService({ database, broadcast: () => {}, ValidationError })['routine.list']()
  assert.deepEqual(stored(), migrated)
  const saved = methods['routine.save']({ id: 'routine-agent', routine: MORNING, author: 'older-client-name' })
  assert.equal(saved.author, 'user')
  assert.equal(methods['routine.save']({ id: 'routine-agent', routine: MORNING }).author, 'agent')
})

test('reads dates and minutes in the host zone set at activation, not the process zone', t => {
  t.after(() => time.setTimeZone(undefined))
  const processZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const zone = processZone === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York'
  activate({ features: { register: () => {} }, timeZone: () => zone })
  assert.equal(time.timeZone(), zone)
  time.setTimeZone('America/New_York')
  const at = Date.UTC(2026, 10, 10, 3, 5)
  assert.deepEqual([time.localDate(at), time.minuteOfDay(at)], ['2026-11-09', 22 * 60 + 5])
  const spring = Date.UTC(2026, 2, 8, 7, 30)
  assert.deepEqual([time.localDate(spring), time.minuteOfDay(spring)], ['2026-03-08', 3 * 60 + 30])
  time.setTimeZone('Asia/Tokyo')
  assert.deepEqual([time.localDate(at), time.minuteOfDay(at)], ['2026-11-10', 12 * 60 + 5])
  assert.equal(time.addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(time.weekdayOf('2026-11-09'), 1)
  time.setTimeZone(undefined)
  const local = new Date(at)
  assert.equal(time.minuteOfDay(at), local.getHours() * 60 + local.getMinutes())
})

test('projects fixed agenda rows from current routine runs without writing a day plan', t => {
  const { db, methods, database } = fixture(t)
  migrateRoutines(db)
  const projections = createRoutineProjections(database)
  const routine = methods['routine.save']({ routine: MORNING })
  assert.deepEqual(projections.routineBlocksOn(TODAY), [{
    id: 'routine:' + routine.id,
    kind: 'routine',
    title: '晨間例行',
    start: 450,
    end: 467,
    fixed: true,
    finishedAt: null,
    routineId: routine.id,
    routineProgress: { done: 0, total: 4, currentStepTitle: '開燈喝水', finished: false }
  }])
  methods['routine.check']({ routineId: routine.id, date: TODAY, itemId: 'light', done: true })
  assert.deepEqual(projections.routineBlocksOn(TODAY)[0].routineProgress, { done: 1, total: 4, currentStepTitle: '暖身', finished: false })
  assert.equal(projections.routineBlocksOn(YESTERDAY)[0].routineProgress.done, 0)
  const finished = methods['routine.complete']({ routineId: routine.id, date: TODAY }).run.finishedAt
  assert.equal(projections.routineBlocksOn(TODAY)[0].finishedAt, finished)
  assert.equal(projections.routineBlocksOn(TODAY)[0].routineProgress.finished, true)
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'timebox_blocks'").get().count, 0)
  methods['routine.archive']({ id: routine.id })
  assert.deepEqual(projections.routineBlocksOn(TODAY), [])
})

test('claims each desktop reminder once and derives the original immediate phone item', t => {
  const { db, methods, database } = fixture(t)
  migrateRoutines(db)
  const projections = createRoutineProjections(database)
  const { id } = methods['routine.save']({ routine: MORNING })
  const at = timeOn(TODAY)
  const title = '晨間例行 · 07:30'
  const body = '開燈喝水：拉開窗簾或站到陽台，順便喝一杯水。'
  const desktop = []
  const publish = reminder => desktop.push(reminder)

  projections.deliverDesktopReminders(at - 1, publish)
  assert.deepEqual(desktop, [])
  assert.deepEqual(projections.routinePhoneAttention(at - 1), [])
  assert.deepEqual(projections.routinePhoneAttention(at), [{
    key: 'routine:' + id + ':' + TODAY, version: 'v1', notice: 'routine', routineId: id,
    title, message: body, immediate: true
  }])
  projections.deliverDesktopReminders(at, publish)
  createRoutineProjections(database).deliverDesktopReminders(at + 60_000, publish)
  assert.deepEqual(desktop, [{ routineId: id, date: TODAY, title, body }])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM routine_reminders').get().n, 1)
})

test('suppresses disabled, completed-window and already-started reminders', t => {
  const { db, methods, database } = fixture(t)
  migrateRoutines(db)
  const projections = createRoutineProjections(database)
  const started = methods['routine.save']({ routine: MORNING })
  const off = methods['routine.save']({ routine: { ...MORNING, remind: { phone: false, desktop: false } } })
  const ended = methods['routine.save']({ routine: { ...MORNING, startMinute: 433 } })
  const at = timeOn(TODAY)
  methods['routine.check']({ routineId: started.id, date: TODAY, itemId: 'light', done: true })
  assert.deepEqual(projections.routinePhoneAttention(at), [])
  const delivered = []
  projections.deliverDesktopReminders(at, reminder => delivered.push(reminder))
  assert.deepEqual(delivered, [])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM routine_reminders').get().n, 0)
  assert.deepEqual(new Set(projections.routineBlocksOn(TODAY).map(block => block.routineId)), new Set([started.id, off.id, ended.id]))
})
