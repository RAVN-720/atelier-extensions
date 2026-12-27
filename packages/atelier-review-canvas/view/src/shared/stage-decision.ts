export type DecisionTone = 'primary' | 'warn' | 'neutral'

export interface DecisionOption {
  /** Branch condition; '' takes the default exit. Absent on the retry. */
  condition?: string
  retry?: true
  label: string
  hint?: string
  /** Leading words of the hint that carry the risk. */
  emphasis?: string
  tone: DecisionTone
  recommended: boolean
}

const pad = (value: number) => String(value).padStart(2, '0')
/** `11/7 22:11` in local time. */
export function formatDecisionTime(at: number): string {
  const date = new Date(at)
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** English agent text keeps `lang="en"` so it reads and wraps as English. */
export const textLang = (value: string): 'en' | undefined => /[㐀-鿿]/.test(value) ? undefined : 'en'

const BACKWARD = new Set(['return_to_dev', 'return_to_review', 'needs_changes'])
/** A choice that sends the work back (to Review or Dev); screen comments ride on it. */
export const isReturnCondition = (condition: string | undefined) => BACKWARD.has(condition ?? '')
/** The send-back choice of a decision, if it has one. */
export const returnOption = (options: DecisionOption[]) => options.find(option => !option.retry && isReturnCondition(option.condition))
