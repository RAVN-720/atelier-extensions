// @vitest-environment node
import { expect, it } from 'vitest'
import type { RoutineDay, RoutineStep } from '../src/contracts/routines'
import { createRoutineMock, ROUTINE_ID, stepsForWeek } from './routine-mock'
import { deriveStates, intervalSeconds, segmentsFor, withPending } from './routine-rules'

const TODAY = '2026-11-09'
const at = (minute: number) => new Date(2026, 10, 9, 0, minute).getTime()
const mock = (scenario: 'fresh' | 'progress' | 'done' = 'progress') => createRoutineMock({ now: () => at(11 * 60 + 37), today: TODAY, scenario, emit: () => {} })
const dayOf = (m: ReturnType<typeof mock>) => m.call('routine.day', { routineId: ROUTINE_ID, date: TODAY }) as RoutineDay

it('applies the week\'s progression: week 2 has 2 rounds of 40/20 and 8 minutes', () => {
  const day = dayOf(mock())
  expect(day.run.week).toBe(2)
  const main = day.run.steps.find(step => step.id === 'main')!
  expect(main.interval).toMatchObject({ rounds: 2, workSeconds: 40, restSeconds: 20 })
  expect(intervalSeconds(main.interval!)).toBe(8 * 40 + 7 * 20)
  expect(main.minutes).toBe(8)
  expect(stepsForWeek(day.routine, 1).find(step => step.id === 'main')!.minutes).toBe(4)
})

it('derives one current step: the first neither done nor skipped; unticking reopens a done step', () => {
  const { run } = dayOf(mock())
  expect(run.stepStates).toEqual({ light: 'done', warm: 'done', main: 'current', cool: 'todo' })
  const checked = new Set(run.checked)
  checked.delete('warm-2')
  expect(deriveStates(run.steps, checked, run.stepStates, new Set(['warm-2']))).toEqual({ light: 'done', warm: 'current', main: 'todo', cool: 'todo' })
  expect(deriveStates(run.steps, new Set(run.checked), { ...run.stepStates, main: 'skipped' })).toMatchObject({ main: 'skipped', cool: 'current' })
})

it('lays unconfirmed ticks and an energy answer over the confirmed day', () => {
  const day = dayOf(mock())
  const pending = withPending(day, new Map([['cool-1', true], ['light', false]]), 4)
  expect(pending.run.checked).toContain('cool-1')
  expect(pending.run.checked).not.toContain('light')
  expect(pending.run.stepStates.light).toBe('current')
  expect(pending.run.energy).toBe(4)
  expect(withPending(day, new Map())).toBe(day)
})

it('builds the guided segments: 5 s ready, work/rest per move and round, no rest after the last', () => {
  const main = dayOf(mock()).run.steps.find(step => step.id === 'main')!
  const segments = segmentsFor(main)
  expect(segments[0]).toMatchObject({ kind: 'ready', seconds: 5, move: 'squat' })
  expect(segments.filter(entry => entry.kind === 'work')).toHaveLength(8)
  expect(segments.filter(entry => entry.kind === 'rest')).toHaveLength(7)
  expect(segments.at(-1)).toMatchObject({ kind: 'work', move: 'plank', round: 1, index: 3 })
  // The rest after the last move of round 1 previews round 2's first move.
  expect(segments[8]).toMatchObject({ kind: 'rest', move: 'squat', round: 1, index: 0 })
  const timer: RoutineStep = { id: 't', kind: 'timer', title: '冥想', note: null, minutes: 3, items: [] }
  expect(segmentsFor(timer).map(entry => [entry.kind, entry.seconds])).toEqual([['ready', 5], ['work', 180]])
})

it('builds guided check segments: 5 s ready on the first open item, one work per item, no rest, ticked items left out', () => {
  const warm = dayOf(mock('fresh')).run.steps.find(step => step.id === 'warm')!
  const shape = (segments: ReturnType<typeof segmentsFor>) => segments.map(entry => [entry.kind, entry.seconds, entry.move, entry.itemId, entry.index])
  expect(shape(segmentsFor(warm))).toEqual([
    ['ready', 5, 'march', 'warm-1', 0],
    ['work', 60, 'march', 'warm-1', 0],
    ['work', 30, 'armcircle', 'warm-2', 1],
    ['work', 30, 'hipcircle', 'warm-3', 2],
    ['work', 60, 'catcow', 'warm-4', 3]
  ])
  expect(shape(segmentsFor(warm, new Set(['warm-1', 'warm-3'])))).toEqual([
    ['ready', 5, 'armcircle', 'warm-2', 1],
    ['work', 30, 'armcircle', 'warm-2', 1],
    ['work', 60, 'catcow', 'warm-4', 3]
  ])
  // All ticked: a second run-through starts from the first item.
  expect(segmentsFor(warm, new Set(warm.items.map(item => item.id)))).toHaveLength(5)
  // An item without a move keeps its timed segment and stands still.
  const plain = { ...warm, items: warm.items.map((item, i) => i === 0 ? { ...item, moveId: null } : item) }
  expect(segmentsFor(plain)[1]).toMatchObject({ kind: 'work', seconds: 60, move: null, itemId: 'warm-1' })
})
