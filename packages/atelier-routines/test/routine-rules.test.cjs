'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const {
  applyRunEdit, buildRun, checkRoutineDraft, EMPTY_RUN, intervalMinutes, routineProgress, routineStreak,
  routineWeek, routineWeekStrip, stepsForWeek, stepStates
} = require('../dist/routine-rules.js')
const { MORNING } = require('./fixtures/morning.cjs')

const routine = (draft = {}) => ({ ...checkRoutineDraft({ ...MORNING, ...draft }), id: 'r1', author: 'agent', createdAt: 0, updatedAt: 0 })

describe('weeks and progression', () => {
  for (const [date, week] of [['2026-11-08', 1], ['2026-11-09', 2], ['2026-11-16', 3]]) {
    it(date + ' is week ' + week, () => assert.equal(routineWeek('2026-11-02', date), week))
  }

  it('recomputes interval minutes, removing the last rest', () => {
    assert.equal(intervalMinutes({ moves: ['squat', 'pushup', 'jack'], workSeconds: 40, restSeconds: 20, rounds: 2 }), 6)
    assert.equal(intervalMinutes({ moves: ['squat'], workSeconds: 5, restSeconds: 0, rounds: 1 }), 1)
  })

  for (const [week, interval, minutes] of [
    [1, { rounds: 2, workSeconds: 40, restSeconds: 20, moves: ['squat', 'pushup', 'jack'] }, 6],
    [5, { rounds: 3, workSeconds: 45, restSeconds: 15, moves: ['plank', 'pushup', 'jack'] }, 9]
  ]) {
    it('applies progression for week ' + week + ' field by field', () => {
      const main = stepsForWeek(routine(), week).find(step => step.id === 'main')
      assert.deepEqual(main.interval, interval)
      assert.equal(main.minutes, minutes)
    })
  }
})

describe('the run', () => {
  const r = routine()
  const steps = stepsForWeek(r, 1)
  const edit = (run, ...edits) => edits.reduce((current, next, index) => applyRunEdit(steps, current, next, 100 + index), run)

  it('has exactly one current step while unfinished', () => {
    assert.deepEqual(stepStates(steps, EMPTY_RUN), { light: 'current', warm: 'todo', main: 'todo', cool: 'todo' })
    const run = edit(null, { kind: 'check', itemId: 'light', done: true }, { kind: 'skipStep', stepId: 'warm' })
    assert.deepEqual(stepStates(steps, run), { light: 'done', warm: 'skipped', main: 'current', cool: 'todo' })
    const { startedAt, stepDoneAt, finishedAt } = run
    assert.deepEqual({ startedAt, stepDoneAt, finishedAt }, { startedAt: 100, stepDoneAt: { light: 100 }, finishedAt: null })
  })

  it('marks a step done when all its items are ticked and reopens it without clearing finishedAt', () => {
    const run = edit(null, { kind: 'check', itemId: 'warm-1', done: true }, { kind: 'check', itemId: 'warm-2', done: true })
    assert.deepEqual(run.stepDoneAt, { warm: 101 })
    const finished = edit(run, { kind: 'complete' }, { kind: 'check', itemId: 'warm-1', done: false })
    assert.equal(finished.finishedAt, 100)
    assert.deepEqual(finished.stepDoneAt, {})
    assert.deepEqual(stepStates(steps, finished), { light: 'todo', warm: 'todo', main: 'todo', cool: 'todo' })
  })

  it('finishes automatically when the last step is settled', () => {
    const run = edit(null, { kind: 'finishStep', stepId: 'light' }, { kind: 'finishStep', stepId: 'warm' }, { kind: 'skipStep', stepId: 'main' }, { kind: 'finishStep', stepId: 'cool' })
    assert.equal(run.finishedAt, 103)
    assert.deepEqual(run.checked, ['light', 'warm-1', 'warm-2', 'cool'])
    assert.deepEqual(routineProgress(buildRun(r, '2026-11-02', run)), { done: 3, total: 4, currentStepTitle: null, finished: true })
  })

  it('refuses an out-of-range energy rating or unknown item/step', () => {
    assert.throws(() => edit(null, { kind: 'energy', energy: 0 }), { message: '精神要是 1–5 分。' })
    assert.throws(() => edit(null, { kind: 'check', itemId: 'nope', done: true }), { message: '找不到這一項。' })
    assert.throws(() => edit(null, { kind: 'skipStep', stepId: 'nope' }), { message: '找不到這一步。' })
  })
})

describe('the done screen', () => {
  const weekdays = routine({ repeat: { freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5], ends: { kind: 'never' } } })

  for (const [name, finished, date, streak] of [
    ['today finished counts', ['2026-11-04', '2026-11-05', '2026-11-06'], '2026-11-06', 3],
    ['the weekend is not a gap', ['2026-11-06', '2026-11-09'], '2026-11-09', 2]
  ]) {
    it(name, () => assert.equal(routineStreak(weekdays, date, new Set(finished)), streak))
  }

  it('shows the Monday–Sunday strip through today', () => {
    assert.deepEqual(routineWeekStrip(weekdays, '2026-11-04', '2026-11-04', new Set(['2026-11-02'])).map(day => day.done),
      [true, false, false, null, null, null, null])
    assert.deepEqual(routineWeekStrip(weekdays, '2026-11-04', '2026-11-04', new Set()).map(day => day.occurs),
      [true, true, true, true, true, false, false])
  })
})

describe('an agent draft', () => {
  for (const [name, change, message] of [
    ['archived status', { status: 'archived' }, '封存請用 routine.archive'],
    ['no steps', { steps: [] }, '步驟要是 1–20 項']
  ]) {
    it('refuses ' + name, () => assert.throws(() => checkRoutineDraft({ ...MORNING, ...change }), new RegExp(message)))
  }

  it('derives interval minutes and drops unknown fields', () => {
    const clean = checkRoutineDraft({ ...MORNING, extra: true })
    assert.equal(clean.steps[2].minutes, 6)
    assert.equal('extra' in clean, false)
  })
})
