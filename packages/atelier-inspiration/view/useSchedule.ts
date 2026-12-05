import { useEffect, useState } from 'react'
import type { ViewBridge } from './bridge'
import { inspirationWakeDelay, isInspirationAvailable, localDayKey, normalizeInspirationState } from './state'

export const ROUND_COOLDOWN_MS = 3 * 60 * 60 * 1000
const WAKE_TICK_MS = 60_000

export function useSchedule(bridge: ViewBridge, active: boolean, now: () => number) {
  const [raw, setRaw] = useState<unknown>()
  const [ready, setReady] = useState(false)
  const [at, setAt] = useState(now)
  useEffect(() => bridge.onDeviceState(value => {
    setRaw(value)
    setAt(now())
  }), [bridge, now])
  useEffect(() => {
    if (!active) return
    let live = true
    void bridge.getDeviceState().then(value => {
      if (!live) return
      setRaw(value); setReady(true); setAt(now())
    }).catch(() => { if (live) { setReady(true); setAt(now()) } })
    return () => { live = false }
  }, [bridge, active, now])

  const state = normalizeInspirationState(raw, at)
  useEffect(() => {
    if (!active) return
    const delay = inspirationWakeDelay(state, now())
    const timer = setTimeout(() => setAt(now()), delay === null ? WAKE_TICK_MS : Math.min(delay, WAKE_TICK_MS))
    return () => clearTimeout(timer)
  }, [active, at, now, state.hiddenUntil])
  return { state, ready, available: isInspirationAvailable(state, at) }
}

export async function finishRound(bridge: ViewBridge, now: number, hiddenUntil: number, accepted: boolean, onlyIfAvailable = false) {
  const prior = normalizeInspirationState(await bridge.getDeviceState(), now)
  if (onlyIfAvailable && !isInspirationAvailable(prior, now)) return
  await bridge.setDeviceState({
    hiddenUntil: Math.max(prior.hiddenUntil, hiddenUntil),
    doneDayKey: localDayKey(now),
    doneCount: prior.doneCount + (accepted ? 1 : 0)
  })
}
