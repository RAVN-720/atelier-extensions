export type InspirationState = {
  /** Epoch ms before which the rail control stays off the rail. */
  hiddenUntil: number
  /** Local day the counter below belongs to; a new day resets it. */
  doneDayKey: string
  /** Chores accepted today, shown back to the user on the next draw. */
  doneCount: number
}

export function localDayKey(now = Date.now()): string {
  const date = new Date(now)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Midnight after `now`, in local time — how long "今天先不要" lasts. */
export function endOfLocalDay(now = Date.now()): number {
  const date = new Date(now)
  date.setHours(24, 0, 0, 0)
  return date.getTime()
}

export function emptyInspirationState(now = Date.now()): InspirationState {
  return { hiddenUntil: 0, doneDayKey: localDayKey(now), doneCount: 0 }
}

/** Tolerates absent and partially written device values. */
export function normalizeInspirationState(parsed: unknown, now = Date.now()): InspirationState {
  const fallback = emptyInspirationState(now)
  if (!parsed || typeof parsed !== 'object') return fallback
  const value = parsed as Partial<InspirationState>
  const dayKey = typeof value.doneDayKey === 'string' ? value.doneDayKey : fallback.doneDayKey
  const sameDay = dayKey === fallback.doneDayKey
  return {
    hiddenUntil: Number.isFinite(value.hiddenUntil) ? Number(value.hiddenUntil) : 0,
    doneDayKey: fallback.doneDayKey,
    doneCount: sameDay && Number.isFinite(value.doneCount) ? Math.max(0, Math.trunc(Number(value.doneCount))) : 0
  }
}

export function isInspirationAvailable(state: InspirationState, now = Date.now()): boolean {
  return now >= state.hiddenUntil
}

/**
 * How long until the control comes back, or null when it already should be.
 * The rail schedules exactly one timer from this so a cooldown that expires
 * while the overlay is open still puts the icon back without a reload.
 */
export function inspirationWakeDelay(state: InspirationState, now = Date.now()): number | null {
  const delay = state.hiddenUntil - now
  return delay > 0 ? delay : null
}
