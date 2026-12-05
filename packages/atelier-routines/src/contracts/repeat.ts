export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** Google Calendar's repeat options. Presets are rules too: 每個工作日 = weekly on 1–5, 每週一 = weekly on 1. */
export interface RepeatRule {
  freq: 'daily' | 'weekly' | 'monthly'
  /** Every N days / weeks / months, at least 1. */
  interval: number
  /** weekly: the weekdays it falls on, non-empty. */
  weekdays?: Weekday[]
  /** monthly: day of month 1–31; a month without that day is skipped. */
  monthDay?: number
  ends: { kind: 'never' } | { kind: 'on'; date: string } | { kind: 'after'; count: number }
}

