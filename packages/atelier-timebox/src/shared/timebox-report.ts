/**
 * Deterministic parser for the user's one-sentence reports. Understands common
 * Traditional Chinese phrasings with half- or full-width digits, Chinese
 * numerals, 半, and 小時/鐘頭/分/分鐘 (plus h/min). Anything else returns null
 * and the daemon asks Jev.
 */

export type TimeboxReport =
  | { kind: 'extend'; minutes: number }
  | { kind: 'delay'; minutes: number }
  | { kind: 'insert'; minutes: number; title: string | null }
  | { kind: 'cantFinish' }

/** Longest duration a report may add, in minutes. */
export const REPORT_MAX_MINUTES = 8 * 60

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** Half-width digits and ASCII punctuation; collapses spaces. */
export function normalizeReport(text: string): string {
  return text
    .replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, match => match === '．' ? '.' : '。')
    .replace(/[：]/g, ':')
    .replace(/[\s　]+/g, ' ')
    .trim()
}

/** 一 … 九十九 → number; null when not a Chinese numeral. */
function chineseNumber(text: string): number | null {
  if (!text) return null
  if (text.includes('十')) {
    const [tens, ones] = text.split('十')
    const t = tens ? DIGITS[tens] : 1
    const o = ones ? DIGITS[ones] : 0
    return t === undefined || o === undefined || tens.length > 1 || ones.length > 1 ? null : t * 10 + o
  }
  return text.length === 1 && DIGITS[text] !== undefined ? DIGITS[text] : null
}

const NUMBER = '(\\d+(?:\\.\\d+)?|[零〇一二兩两三四五六七八九十]{1,3})'
const HOUR_UNIT = '(?:個)?(半)?\\s*(?:小時|鐘頭|hours?|hrs?|h)(半)?'
const MINUTE_UNIT = '(?:分鐘|分|minutes?|mins?|m)(?![a-z])'

/** Half-width digits or a Chinese numeral (一 … 九十九) → number; null otherwise. */
export const toNumber = (raw: string) => /^\d/.test(raw) ? Number(raw) : chineseNumber(raw)

/** Total minutes mentioned in the text (「1 小時 20 分」= 80, 「一個半小時」= 90, 「半小時」= 30); null when none. */
export function parseDuration(input: string): number | null {
  const text = normalizeReport(input)
  let total = 0
  let found = false
  let rest = text.replace(new RegExp(`${NUMBER}\\s*${HOUR_UNIT}`, 'gi'), (match, raw: string, half1?: string, half2?: string) => {
    const value = toNumber(raw)
    if (value === null) return match
    total += Math.round(value * 60) + (half1 || half2 ? 30 : 0); found = true
    return ' '
  })
  rest = rest.replace(/半(?:個)?(?:小時|鐘頭)/g, () => { total += 30; found = true; return ' ' })
  rest.replace(new RegExp(`${NUMBER}\\s*${MINUTE_UNIT}`, 'gi'), (_match, raw: string) => {
    const value = toNumber(raw)
    if (value === null) return _match
    total += Math.round(value); found = true
    return ' '
  })
  return found && total > 0 ? total : null
}

const CANT_FINISH = /(做不完|弄不完|完成不了|做不好|來不及(?:做)?完|明天(?:再|繼續)(?:做|弄)?|今天不做了|先停)/
const INSERT = /(插|臨時|突然|多了?一件|加一件|加個)/
const DELAY = /(晚|遲|延後|延遲|拖|慢)/
const EXTEND = /(還要|還需要|還得|再|多|延長|加)/

/** The insert's title: text after 「:」, else what is left once the command words and duration are removed. */
function insertTitle(text: string): string | null {
  const afterColon = text.split(':').slice(1).join(':').trim()
  if (afterColon) return afterColon.slice(0, 120)
  const stripped = text
    .replace(new RegExp(`${NUMBER}\\s*(?:${HOUR_UNIT}|${MINUTE_UNIT})`, 'gi'), ' ')
    .replace(/半(?:個)?(?:小時|鐘頭)/g, ' ')
    .replace(/(插入|插進|插|臨時|突然|多了|加個|加|一件事|件事|一件|事情|一個|要|有|了|，|,|。)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped ? stripped.slice(0, 120) : null
}

export function parseTimeboxReport(input: string): TimeboxReport | null {
  const text = normalizeReport(input)
  if (!text) return null
  if (CANT_FINISH.test(text)) return { kind: 'cantFinish' }
  const minutes = parseDuration(text)
  if (minutes === null || minutes > REPORT_MAX_MINUTES) return null
  if (INSERT.test(text)) return { kind: 'insert', minutes, title: insertTitle(text) }
  if (DELAY.test(text)) return { kind: 'delay', minutes }
  if (EXTEND.test(text)) return { kind: 'extend', minutes }
  return null
}
