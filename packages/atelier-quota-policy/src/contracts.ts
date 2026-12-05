export interface PaceReading { at: number; usedPercent: number; recentPerHour: number; sustainablePerHour: number; ratio: number; coverageMs: number }
export interface PaceAlarm { key: string; providerId: string; accountKey: string; since: number }
export interface QuotaReading { at: number; usedPercent: number; resetAtMs: number | null; accountKey: string | null }
export interface QuotaSample {
  at: number; providerId: string; accountKey: string | null; connected: boolean
  usedPercent: number | null; resetAtMs: number | null; sessionUsedPercent: number | null; sessionResetAtMs: number | null; error: string | null
}
