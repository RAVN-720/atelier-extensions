/** Pure matter rules shared by the daemon and both clients (docs/matters.md). */
export const MATTER_MIN_DELAY_MS = 15 * 60_000
export const MATTER_MAX_DELAY_MS = 7 * 24 * 60 * 60_000
/** A monitor run that ends without choosing its next check is re-armed this far ahead. */
export const MATTER_FALLBACK_DELAY_MS = 24 * 60 * 60_000
/** The close question's options, as the user answers them. */
export const MATTER_CLOSE_CHOICE = '結案'
export const MATTER_CONTINUE_CHOICE = '繼續追蹤'

/** A next check lands 15 minutes … 7 days from now. */
export function clampMatterRunAt(runAt: number, now = Date.now()): number {
  return Math.min(Math.max(runAt, now + MATTER_MIN_DELAY_MS), now + MATTER_MAX_DELAY_MS)
}

