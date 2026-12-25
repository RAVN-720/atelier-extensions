// @vitest-environment jsdom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INSPIRATION_DRAW_MS, INSPIRATION_MAX_REROLLS, InspirationRound } from './Round'
import { endOfLocalDay, localDayKey, type InspirationState } from './state'
import { INSPIRATION_CHORES } from './Round'
import { ROUND_COOLDOWN_MS } from './useSchedule'
import { Trigger } from './trigger'
import type { ViewBridge } from './bridge'

const NOW = new Date('2026-09-06T14:30:00').getTime()
const at = (delay: number, doneCount = 0): InspirationState => ({ hiddenUntil: NOW + delay, doneDayKey: localDayKey(NOW), doneCount })
const trigger = () => screen.getByRole('button', { name: /靈感：抽一件/ })
const expectNoTrigger = () => expect(screen.queryByRole('button', { name: /靈感：抽一件/ })).toBeNull()
const open = () => fireEvent.click(trigger())
const settle = () => act(() => { vi.advanceTimersByTime(INSPIRATION_DRAW_MS) })
const flush = () => act(async () => {})
const random = () => 0

function mount(initial?: InspirationState) {
  let clock = NOW
  let stored = initial
  let dismiss: (() => void) | undefined
  let activate: ((active: boolean) => void) | undefined
  const listeners = new Set<(value: unknown) => void>()
  const write = (value: InspirationState) => {
    stored = value
    for (const listener of listeners) listener(stored)
  }
  const bridge: ViewBridge = {
    onState: () => () => {},
    getDeviceState: async () => stored,
    setDeviceState: async value => write(value),
    onDeviceState(listener) {
      listeners.add(listener)
      listener(stored)
      return () => { listeners.delete(listener) }
    },
    emit: name => { if (name === 'open') show?.(); else if (name === 'dismiss') dismiss?.() }
  }
  let show: (() => void) | undefined
  const now = () => clock
  function Fixture() {
    const [visible, setVisible] = useState(false)
    const [active, setActive] = useState(true)
    show = () => setVisible(true)
    dismiss = () => setVisible(false)
    activate = setActive
    const state = { active, params: { open: String(visible) } }
    return <><Trigger host={bridge} state={state} now={now}/>{visible && <InspirationRound host={bridge} state={state} now={now} random={random}/>}</>
  }
  return { ...render(<Fixture/>), write, stored: () => stored, advance: (to: number) => { clock = NOW + to },
    dismiss: () => dismiss?.(), activate: (active: boolean) => activate?.(active) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('inspiration views', () => {
  it('brings the trigger back with a corner badge when the cooldown expires', async () => {
    const view = mount(at(30_000))
    await flush()
    expectNoTrigger()
    view.advance(31_000)
    act(() => { vi.advanceTimersByTime(31_000) })
    expect(trigger().querySelector('.inspiration-badge')?.getAttribute('aria-hidden')).toBe('true')
    open()
    expect(trigger().querySelector('.inspiration-badge')).toBeNull()
  })

  it('spins the reel before exposing the result actions', async () => {
    mount()
    await flush()
    open()
    act(() => { vi.advanceTimersByTime(INSPIRATION_DRAW_MS - 1) })
    expect(screen.getByText('輪盤轉動中…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /好，我做這個/ })).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(INSPIRATION_CHORES[0].label)
    expect(screen.getByText('2–5 分鐘 · 隨手')).toBeTruthy()
  })

  it('skips the reel entirely under reduced motion', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    const view = mount()
    await flush()
    open()
    expect(view.container.querySelector('.inspiration-reel')).toBeNull()
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(INSPIRATION_CHORES[0].label)
  })

  it('does not repeat a draw and disables reroll after the cap', async () => {
    mount()
    await flush()
    open(); settle()
    const names = new Set([screen.getByRole('heading', { level: 3 }).textContent])
    for (let index = 0; index < INSPIRATION_MAX_REROLLS; index++) {
      fireEvent.click(screen.getByRole('button', { name: /換一個/ }))
      expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
      settle()
      names.add(screen.getByRole('heading', { level: 3 }).textContent)
    }
    expect(names.size).toBe(INSPIRATION_MAX_REROLLS + 1)
    expect((screen.getByRole('button', { name: /換一個/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each([
    ['好，我做這個', at(ROUND_COOLDOWN_MS, 1)],
    ['今天先不要', { ...at(0), hiddenUntil: endOfLocalDay(NOW) }],
    ['關閉靈感', at(ROUND_COOLDOWN_MS)]
  ])('stores the expected cooldown after %s', async (button, expected) => {
    const view = mount()
    await flush()
    open(); settle()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })) })
    expectNoTrigger()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.stored()).toEqual(expected)
  })

  it('drops an open result when another display starts a cooldown', async () => {
    const view = mount()
    await flush()
    open(); settle()
    await act(async () => { view.write(at(ROUND_COOLDOWN_MS, 1)) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expectNoTrigger()
    view.advance(ROUND_COOLDOWN_MS + 1)
    act(() => { vi.advanceTimersByTime(ROUND_COOLDOWN_MS + 1) })
    expect(trigger()).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('spends a round dismissed by the host utility or chat', async () => {
    const view = mount()
    await flush()
    open()
    await act(async () => { view.dismiss() })
    expectNoTrigger()
    expect(view.stored()).toEqual(at(ROUND_COOLDOWN_MS))
  })

  it('reconciles a cooldown after the host resumes a suspended view', async () => {
    const view = mount(at(30_000, 1))
    await flush()
    expectNoTrigger()
    act(() => view.activate(false))
    view.advance(60_000)
    await act(async () => view.activate(true))
    expect(trigger()).toBeTruthy()
  })

  it('clears the timer on unmount during a draw', async () => {
    const view = mount()
    await flush()
    open()
    view.unmount()
    await act(async () => { vi.advanceTimersByTime(0) })
    expect(vi.getTimerCount()).toBe(0)
  })
})
