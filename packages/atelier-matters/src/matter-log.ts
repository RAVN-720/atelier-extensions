import type { MatterTimelineEntry, MatterTimelineKind } from './contracts'
import { matterTimeZone, matterUserName, zonedInstant } from './settings'

/**
 * Pure readers for a matter folder's `log.md` and `AGENTS.md` (docs/matters.md).
 * No file or DB access: `matters.ts` reads the files and rows and passes them in.
 */

/** Entries Atelier itself writes carry this marker on their heading, e.g. `## 2026-11-20 10:25 <!-- matter:fallback -->`. */
export type MatterLogMarker = Extract<MatterTimelineKind, 'start' | 'fallback' | 'close-asked' | 'closed' | 'reopened'>
const MARKERS: readonly MatterLogMarker[] = ['start', 'fallback', 'close-asked', 'closed', 'reopened']
export const matterLogMarker = (kind: MatterLogMarker) => `<!-- matter:${kind} -->`

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Entries written before markers existed, recognized by the fixed text Atelier wrote. A close
 * confirmation names 使用者, or the profile's `userName` that older entries used instead.
 */
function legacyMarkers(userName: string | null): Array<[RegExp, MatterLogMarker]> {
  const who = userName ? `(?:使用者|${escapeRegExp(userName)})` : '使用者'
  return [
    [/^Atelier：這次監看沒有排下次檢查/, 'fallback'],
    [new RegExp(`^${who}\\s*確認結案`), 'closed'],
    [/^重新追蹤：/, 'reopened']
  ]
}

export interface MatterLogOptions {
  /** The zone log headings are written in; defaults to the host's. */
  timeZone?: string
  /** The user's name older close confirmations used; defaults to the profile's `userName`. */
  userName?: string | null
}

const HEADING = /^##\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\b(.*)$/

export interface MatterLogEntry {
  at: number
  /** Atelier's own marker (or the fixed text it wrote before markers), null for an entry the monitor wrote. */
  marker: MatterLogMarker | null
  lines: string[]
}

/** `log.md` → its dated entries in file order (oldest first). Text before the first heading is ignored. */
export function parseMatterLog(text: string, options: MatterLogOptions = {}): MatterLogEntry[] {
  const timeZone = options.timeZone ?? matterTimeZone()
  const legacy = legacyMarkers(options.userName === undefined ? matterUserName() : options.userName)
  const entries: MatterLogEntry[] = []
  let current: MatterLogEntry | null = null
  for (const raw of text.split(/\r?\n/)) {
    const heading = HEADING.exec(raw.trim())
    if (heading) {
      const [, year, month, day, hour, minute, rest] = heading
      const at = zonedInstant(+year, +month, +day, +hour, +minute, timeZone)
      const marker = MARKERS.find(kind => rest.includes(matterLogMarker(kind))) ?? null
      current = { at, marker, lines: [] }
      entries.push(current)
      continue
    }
    if (!current) continue
    if (/^#{1,2}\s/.test(raw.trim())) { current = null; continue }
    const line = raw.trim().replace(/^[-*+]\s+/, '').trim()
    if (line) current.lines.push(line)
  }
  for (const entry of entries) entry.marker ??= legacy.find(([pattern]) => pattern.test(entry.lines[0] ?? ''))?.[1] ?? null
  return entries
}

export interface MatterNoticeRow { at: number; title: string; message: string }
export interface MatterCloseQuestionRow { at: number; reason: string | null }

/** A notice or close question belongs to the log entry nearest in time, within this window. */
const MATCH_WINDOW_MS = 60 * 60_000

function claimNearest(entries: Array<MatterTimelineEntry & { order: number }>, kinds: MatterTimelineKind[], at: number, taken: Set<number>) {
  let best = -1, bestDistance = Infinity
  for (let index = 0; index < entries.length; index++) {
    if (taken.has(index) || !kinds.includes(entries[index].kind)) continue
    const distance = Math.abs(entries[index].at - at)
    if (distance <= MATCH_WINDOW_MS && distance < bestDistance) { best = index; bestDistance = distance }
  }
  if (best < 0) return null
  taken.add(best)
  return best
}

/**
 * The matter's timeline, newest first. Kinds: Atelier's markers, else the first
 * entry is `start`, else `check`; a check matched to a `matter_notices` row is
 * `notified`. Notices and close questions without a log entry still appear.
 * A notified or close-asked entry is `unread` while the matter is active and
 * the user has not opened it since (`seenAt`).
 */
export function buildMatterTimeline(log: MatterLogEntry[], input: {
  notices: MatterNoticeRow[]
  closeQuestions: MatterCloseQuestionRow[]
  seenAt: number | null
  active: boolean
}): MatterTimelineEntry[] {
  const entries: Array<MatterTimelineEntry & { order: number; event?: number }> = log.map((entry, index) => {
    const kind: MatterTimelineKind = entry.marker ?? (index === 0 ? 'start' : 'check')
    return { at: entry.at, kind, lines: entry.lines, order: index }
  })
  const takenNotices = new Set<number>()
  for (const notice of [...input.notices].sort((a, b) => a.at - b.at)) {
    const index = claimNearest(entries, ['check'], notice.at, takenNotices)
    const value = { title: notice.title, message: notice.message }
    if (index === null) entries.push({ at: notice.at, kind: 'notified', lines: [notice.message], notice: value, order: entries.length, event: notice.at })
    else Object.assign(entries[index], { kind: 'notified', notice: value, event: notice.at })
  }
  const takenQuestions = new Set<number>()
  for (const question of [...input.closeQuestions].sort((a, b) => a.at - b.at)) {
    const index = claimNearest(entries, ['close-asked'], question.at, takenQuestions)
    if (index === null) entries.push({ at: question.at, kind: 'close-asked', lines: question.reason ? [question.reason] : [], order: entries.length, event: question.at })
    else entries[index].event = question.at
  }
  return entries
    .sort((a, b) => b.at - a.at || b.order - a.order)
    .map(({ order: _order, event, ...entry }) => {
      const needsUser = entry.kind === 'notified' || entry.kind === 'close-asked'
      const unread = needsUser && input.active && (input.seenAt === null || (event ?? entry.at) > input.seenAt)
      return unread ? { ...entry, unread: true } : entry
    })
}

export interface MatterBrief { summary: string; doneCondition: string; identifiers: Record<string, string> }

/** The facts `matter.create` wrote into the generated AGENTS.md; a missing section reads as empty. */
export function parseMatterAgents(text: string): MatterBrief {
  const sections = new Map<string, string[]>()
  let current: string[] | null = null
  for (const raw of text.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(raw)
    if (heading) { current = []; sections.set(heading[1].toLowerCase(), current); continue }
    if (/^#\s/.test(raw)) { current = null; continue }
    current?.push(raw)
  }
  const block = (name: string) => (sections.get(name) ?? []).join('\n').trim()
  const identifiers: Record<string, string> = {}
  for (const raw of sections.get('identifiers') ?? []) {
    const item = /^\s*[-*]\s+(.+)$/.exec(raw)?.[1]
    if (!item) continue
    const colon = item.indexOf(': ')
    if (colon <= 0) continue
    identifiers[item.slice(0, colon).trim()] = item.slice(colon + 2).trim()
  }
  return { summary: block('what this is'), doneCondition: block('done condition'), identifiers }
}
