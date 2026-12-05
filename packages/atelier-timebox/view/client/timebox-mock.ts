import type {
  CalendarOption, CalendarSources, DayBlock, DayBlockKind, DayBlockStatus, DayPlan, DayView, FocusCandidate, FragmentDue, FragmentItem, MovedItem, NewItem,
  PlanningDraft, RepeatRule, RepeatScope, ReplanChange, ReplanProposal, TimeboxEditResult, TimeboxNow, TimeboxNowState, TimeboxProcedures,
  ScheduleRule, ScheduleRules, UnplacedItem
} from '../../src/shared/contracts/timebox'
import { checkScheduleRule, ruleSummary } from '../../src/shared/timebox-schedule-rules'
import { SCOPE_REQUIRED, STALE_PROPOSAL, dateWeekday, shortTime } from './timebox-edit'
import { calendarRange, calendarTime, dateLabel, dayOfMonth, shiftDate } from './timebox-format'
import { createRoutineMock, type RoutineMock, type RoutineScenario } from '../test/routine/routine-mock'

/** Moments of the canvas sample day (Monday 2026-11-09) the browser preview can show. */
export type TimeboxScenario = 'planning' | 'free' | 'focus' | 'fragment' | 'headsUp' | 'timeUp' | 'overrun' | 'earlyDone'
export const TIMEBOX_SCENARIOS: readonly TimeboxScenario[] = ['planning', 'free', 'focus', 'fragment', 'headsUp', 'timeUp', 'overrun', 'earlyDone']

export interface TimeboxMock {
  /** True for any `timebox.*` path. */
  handles(path: string): boolean
  /** Answers a `timebox.*` procedure; rejects with a plain Traditional Chinese message on unknown ids / stale proposals. Returns cloned data. */
  call(path: string, input?: unknown): Promise<unknown>
  /** Fires after every state change (mutation or scenario switch). */
  subscribe(listener: () => void): () => void
  /** Rebuilds state from scratch, resets the clock, notifies. */
  setScenario(scenario: TimeboxScenario): void
  scenario(): TimeboxScenario
  /** Current mock clock, epoch ms. */
  now(): number
  /** A fragment starts waiting for the user now (the preview's 「排的時候又進來 1 件」). The plan is untouched,
   * so an open placement preview goes stale and 套用 is refused until it is rebuilt. */
  arriveFragment(): FragmentItem
  /** The 日曆 view's Google connection (default connected); a scenario switch keeps it. */
  setGoogle(state: GoogleState): void
  /** With `routines`: the user's 晨間例行 (`routine.*`), its blocks laid on every day the timebox answers. */
  routines: RoutineMock | null
}

export type GoogleState = CalendarSources['google']
export const GOOGLE_STATES: readonly GoogleState[] = ['connected', 'needs_reauth', 'disconnected', 'not_configured']
/** The calendars the user's Google account sees: their own (primary), the work one they subscribe to, and a holiday calendar. */
const SAMPLE_CALENDARS: readonly CalendarOption[] = [
  { id: 'sam@example.com', name: 'sam@example.com', color: '#4285f4', primary: true, busyOnly: false, selected: true },
  { id: 'sam@work.example.com', name: 'sam@work.example.com', color: '#33b679', primary: false, busyOnly: false, selected: false },
  { id: 'zh-tw.taiwan#holiday@group.v.calendar.google.com', name: '台灣的節慶假日', color: null, primary: false, busyOnly: false, selected: false }
]
const REAUTH_ERROR = 'Google 授權已過期（測試模式的授權 7 天後失效），請重新連線。'
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=preview&redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2F&response_type=code&scope=calendar'

const DATE = '2026-11-09'
const WORK_START = 570, WORK_END = 1110
/** Between blocks; a break may follow a block directly. */
const BUFFER = 10
/** Leftover gaps shorter than this are not shown as 空檔. */
const MIN_FREE = 20
/** Focus work longer than this is split into parts. */
const MAX_PART = 90
const HEADS_UP_MINUTES = 5
/** 時間到 lasts this long past the end, then it reads 超時 (as the host does). */
const TIME_UP_MINUTES = 2
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR

const hm = (h: number, m: number) => h * 60 + m
/** Local instant of a whole minute of the sample day. */
const msAt = (minute: number) => new Date(2026, 10, 9, 0, minute).getTime()
const MIDNIGHT = msAt(0)
/** Fractional minute of the sample day. */
const minuteAt = (ms: number) => (ms - MIDNIGHT) / MINUTE
const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
const range = (start: number, end: number) => `${clock(start)}–${clock(end)}`
const byStart = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start - b.start || a.end - b.end
const uid = () => typeof globalThis.crypto?.randomUUID === 'function'
  ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

const SCENARIO_AT: Record<TimeboxScenario, number> = {
  planning: hm(8, 50), free: hm(13, 2), focus: hm(11, 37), fragment: hm(13, 18),
  headsUp: hm(12, 5), timeUp: hm(12, 10), overrun: hm(12, 18), earlyDone: hm(15, 50)
}
/** Scenarios inside the 設計時間盒 UI block, where two fragments arrived and are held. */
const IN_DESIGN_BLOCK: readonly TimeboxScenario[] = ['focus', 'headsUp', 'timeUp', 'overrun']

const B_MORNING = 'tb-fragments-morning', B_STANDUP = 'tb-standup', B_LUNCH = 'tb-lunch', B_TODAY = 'tb-fragments-today', B_CLIENT = 'tb-client-meeting'
const C_DESIGN = 'task-timebox-ui', C_FILM = 'task-short-film', C_MIX = 'task-track-mix'

interface Block extends DayBlock {
  /** Closed for today without finishing (「做不完」): no longer current, shown as past. */
  closed?: true
}
interface Plan { revision: number; blocks: Block[]; movedToTomorrow: MovedItem[]; updatedAt: number }
interface Pending {
  proposal: ReplanProposal; blocks: Block[]; moved: MovedItem[]; added: FocusCandidate[]
  /** Waiting fragments when it was built: one arriving later makes it stale. */
  seen: Set<string>
  /** Waiting fragments it put into fragment blocks. */
  joined: string[]
}
/** An item the user saved for a day not planned yet (or a past day): set-time ones show on that day's axis, the rest are unplaced.
 * `id` is the day view's id, `saved:<itemId>`, as the host's. */
interface Saved { id: string; date: string; item: NewItem }
/** A repeating item from the day it was created on; `until` and `skip` come from 這次和之後 / 只有這次 edits. */
interface Series { id: string; item: NewItem; start: string; until: string | null; skip: Set<string> }
interface State {
  scenario: TimeboxScenario
  draft: PlanningDraft
  fragments: Map<string, FragmentItem>
  /** Fragments cleared by completing their block. */
  cleared: Set<string>
  plan: Plan | null
  early: { blockId: string; freeUntil: number } | null
  proposals: Map<string, Pending>
  /** Fragments that arrived through `arriveFragment`. */
  arrivals: Set<string>
  saved: Saved[]
  series: Map<string, Series>
}
interface Span { start: number; end: number; kind: DayBlockKind }

function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number), [ty, tm] = to.split('-').map(Number)
  return (ty - fy) * 12 + (tm - fm)
}
const utc = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d) }
const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY)

/** Whether a rule starting on `start` falls on `date` (weeks counted from the Sunday of the start's week, as Google does). */
function ruleHits(rule: RepeatRule, start: string, date: string): boolean {
  const offset = daysBetween(start, date)
  if (offset < 0 || (rule.ends.kind === 'on' && date > rule.ends.date)) return false
  const interval = Math.max(1, rule.interval)
  return rule.freq === 'daily' ? offset % interval === 0
    : rule.freq === 'weekly' ? (rule.weekdays ?? []).includes(dateWeekday(date)) && Math.floor((offset + dateWeekday(start)) / 7) % interval === 0
      : dayOfMonth(date) === rule.monthDay && monthsBetween(start, date) % interval === 0
}
function occursOn(rule: RepeatRule, start: string, date: string): boolean {
  if (!ruleHits(rule, start, date)) return false
  if (rule.ends.kind !== 'after') return true
  let count = 0
  for (let day = start; day <= date; day = shiftDate(day, 1)) if (ruleHits(rule, start, day)) count++
  return count <= rule.ends.count
}
/** The first day on or after `from` a rule falls on. */
function firstHit(rule: RepeatRule, start: string, from = start): string | null {
  for (let offset = 0; offset < 800; offset++) {
    const date = shiftDate(from, offset)
    if (rule.ends.kind === 'on' && date > rule.ends.date) return null
    if (occursOn(rule, start, date)) return date
  }
  return null
}
function fail(message: string, code?: string): never { throw Object.assign(new Error(message), code ? { code } : {}) }
/** The host's wording for edits from the day panel (src/main/timebox.ts, src/shared/timebox-edit.ts). */
const NOT_FOUND = '找不到這個時段，或它不是這一天的。'
const PAST_NEEDS_TIME = '過去的日子要選時間。'
const PAST_DAY_END = '超過這一天了。'
const SCOPE_HELP = '這是重複的時間盒，要改哪幾次？只有這次、這次和之後，或全部。'
const LUNCH_UNPLANNED = '這一天還沒排計畫，午餐要排好計畫後才能調整。'
const NO_TIME_YET = '這件還沒有時間，排計畫時放進去。'
const REPEAT_ENDS_EARLY = '結束日期要在開始那天或之後。'
/** 11 月 9 日 */
const monthDay = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`
/** Proposal titles carry the part suffix, as the host's do: 短片試拍 · 1/2. */
const partTitle = (b: Pick<DayBlock, 'title' | 'part'>) => b.part && b.part.count > 1 ? `${b.title} · ${b.part.index}/${b.part.count}` : b.title
const dueLabel = (due: FragmentDue) => due === 'morning' ? '上午' : '今天'
const fragmentTitle = (items: FragmentItem[]) => `零碎 · ${dueLabel(items.every(f => f.due === 'morning') ? 'morning' : 'today')} ${items.length} 件`
/** Minutes a block of this kind needs after the block before it. */
const leadInto = (kind: DayBlockKind) => kind === 'break' ? 0 : BUFFER

function blank(id: string, kind: DayBlockKind, title: string, start: number, end: number): Block {
  return { id, kind, title, start, end, status: 'upcoming', part: null, focusItemId: null, fragmentIds: [], oldestWaitingSince: null,
    calendarEventId: kind === 'free' ? null : `gcal-${id}`, fixed: false, finishedAt: null, earlyMinutes: null, extendedMinutes: null }
}
function fragmentBlock(id: string, items: FragmentItem[], start: number): Block {
  const minutes = items.reduce((sum, f) => sum + f.estimateMinutes, 0)
  return { ...blank(id, 'fragment', fragmentTitle(items), start, start + minutes), fragmentIds: items.map(f => f.id), oldestWaitingSince: Math.min(...items.map(f => f.waitingSince)) }
}
function calendarBlock(id: string, kind: 'meeting' | 'break', title: string, start: number, end: number, calendarEventId: string): Block {
  return { ...blank(id, kind, title, start, end), calendarEventId, fixed: kind === 'meeting' }
}
function focusBlock(item: { id: string; title: string }, index: number, count: number, slot: { start: number; end: number }): Block {
  const id = count > 1 ? `tb-focus-${item.id}-${index}` : `tb-focus-${item.id}`
  return { ...blank(id, 'focus', item.title, slot.start, slot.end), focusItemId: item.id, part: count > 1 ? { index, count } : null }
}

/** Gaps inside work hours between the given spans, with the kinds on either side. */
function gapsOf(spans: Span[]) {
  const gaps: Array<{ start: number; end: number; prev: DayBlockKind | null; next: DayBlockKind | null }> = []
  let edge = WORK_START, prev: DayBlockKind | null = null
  for (const span of [...spans].sort(byStart)) {
    if (span.start > edge) gaps.push({ start: edge, end: Math.min(span.start, WORK_END), prev, next: span.kind })
    if (span.end >= edge) { edge = span.end; prev = span.kind }
  }
  if (WORK_END > edge) gaps.push({ start: edge, end: WORK_END, prev, next: null })
  return gaps
}

/** First slot of `length` minutes starting no earlier than `from`, keeping buffers; `tight` is the first later gap it did not fit. */
function findSlot(spans: Span[], kind: DayBlockKind, length: number, from: number): { slot: Span | null; tight: { start: number; end: number } | null } {
  let tight: { start: number; end: number } | null = null
  for (const gap of gapsOf(spans)) {
    if (gap.end <= from) continue
    const start = Math.max(from, gap.prev ? gap.start + leadInto(kind) : gap.start)
    const limit = gap.next ? gap.end - leadInto(gap.next) : gap.end
    if (start + length <= limit) return { slot: { start, end: start + length, kind }, tight }
    tight ??= { start: Math.max(gap.start, from), end: gap.end }
  }
  return { slot: null, tight }
}

/** 空檔: leftover gaps of at least MIN_FREE minutes after buffers (none needed after a fragment block or at the edges of the day). */
function freeBlocks(blocks: Block[]): Block[] {
  return gapsOf(blocks).flatMap(gap => {
    const start = gap.start + (gap.prev && gap.prev !== 'fragment' ? BUFFER : 0)
    const end = gap.end - (gap.next ? leadInto(gap.next) : 0)
    return end - start >= MIN_FREE ? [blank(`tb-gap-${start}`, 'free', '空檔', start, end)] : []
  })
}

/** Fixed calendar items plus the two fragment blocks; focus items fill the first gaps that fit, in order. */
function layoutDay(focus: Array<{ id: string; title: string; estimateMinutes: number }>, fragments: FragmentItem[], from: number) {
  const morning = fragments.filter(f => f.due === 'morning'), today = fragments.filter(f => f.due === 'today')
  const blocks: Block[] = [
    ...(morning.length ? [fragmentBlock(B_MORNING, morning, WORK_START)] : []),
    calendarBlock(B_STANDUP, 'meeting', '站會', hm(10, 0), hm(10, 30), 'gcal-evt-standup'),
    calendarBlock(B_LUNCH, 'break', '午餐', hm(12, 10), hm(13, 0), 'gcal-evt-lunch'),
    ...(today.length ? [fragmentBlock(B_TODAY, today, hm(13, 10))] : []),
    calendarBlock(B_CLIENT, 'meeting', '客戶會議', hm(14, 0), hm(15, 0), 'gcal-evt-client')
  ]
  const moved: MovedItem[] = []
  for (const item of focus) {
    const count = Math.ceil(item.estimateMinutes / MAX_PART)
    const size = Math.max(5, Math.floor(item.estimateMinutes / count / 5) * 5)
    const lengths = Array.from({ length: count }, (_, i) => i === count - 1 ? item.estimateMinutes - size * (count - 1) : size)
    const parts: Block[] = []
    let cursor = from
    for (const [i, length] of lengths.entries()) {
      const { slot } = findSlot([...blocks, ...parts], 'focus', length, cursor)
      if (!slot) break
      parts.push(focusBlock(item, i + 1, count, slot))
      cursor = slot.end
    }
    if (parts.length === count) blocks.push(...parts)
    else moved.push({ id: item.id, title: item.title, estimateMinutes: item.estimateMinutes, reason: `沒有連續 ${Math.max(...lengths)} 分的空檔` })
  }
  return { blocks: blocks.sort(byStart), moved }
}

const SAMPLE_PROJECTS = [{ id: 'shop', name: 'Shop' }, { id: 'atelier', name: 'Atelier' }, { id: 'trip', name: 'Trip' }, { id: 'bookshop', name: '書坊專案' }]
const SAMPLE_PROJECT_IDS: Record<string, string> = Object.fromEntries(SAMPLE_PROJECTS.map(project => [project.name, project.id]))

function sampleFragments(nowMs: number, held: boolean): FragmentItem[] {
  const item = (sourceKind: FragmentItem['sourceKind'], sourceId: string, title: string, projectName: string, taskId: string | null, conversationId: string | null,
    estimateMinutes: number, due: FragmentDue, waitingSince: number): FragmentItem =>
    ({ id: `${sourceKind}:${sourceId}`, sourceKind, sourceId, title, projectId: SAMPLE_PROJECT_IDS[projectName] ?? null, projectName, taskId, conversationId, estimateMinutes, due, waitingSince, blocking: false })
  return [
    item('human-stage', 'stage-shop-report-review', 'Review Shop 報表修正 PR', 'Shop', 'shop-report-fix', null, 10, 'morning', nowMs - 2 * DAY),
    item('human-stage', 'stage-testflight-uat', 'TestFlight 驗收', 'Atelier', 'atelier-testflight', null, 15, 'morning', nowMs - 5 * HOUR),
    item('human-stage', 'stage-subtitle-delivery', '確認字幕重構的交付畫面', 'Atelier', 'atelier-subtitle-refactor', null, 10, 'today', nowMs - 4 * DAY),
    item('interaction', 'ask-owner-weekly-score', 'Owner 週報打分', 'Atelier', null, 'conv-atelier', 10, 'today', nowMs - DAY),
    item('human-stage', 'stage-bookshop-sa-review', 'Review 書坊 SA 文件', '書坊專案', 'bookshop-sa-doc', null, 10, 'today', nowMs - 12 * HOUR),
    // Arrived during the 10:40 focus block; held until it ends.
    ...held ? [
      item('human-stage', 'stage-timebox-contract-review', 'Review 時間盒合約 PR', 'Atelier', 'atelier-timebox-contract', null, 10, 'today', msAt(hm(11, 5))),
      item('interaction', 'ask-shop-alert-threshold', '確認 Shop 告警門檻', 'Shop', null, 'conv-shop-alerts', 5, 'today', msAt(hm(11, 22)))
    ] : []
  ]
}

function sampleDraft(fragments: FragmentItem[]): PlanningDraft {
  const candidate = (id: string, title: string, projectName: string | null, reason: string, classSource: FocusCandidate['classSource'], estimateMinutes: number): FocusCandidate =>
    ({ id, taskId: id, title, projectName, reason, classSource, estimateMinutes, selected: true, estimateNote: null })
  return {
    date: DATE, workStart: WORK_START, workEnd: WORK_END, freeMinutes: 340, calendarSource: 'google', calendarWarning: null,
    focus: [
      candidate(C_DESIGN, '設計時間盒 UI', 'Atelier', '要你跟 AI 邊做邊調', 'jev', 90),
      candidate(C_FILM, '短片試拍', null, 'Atelier 還沒自動做過', 'rule', 120),
      candidate(C_MIX, '新曲混音', null, '還沒有自動化流程', 'rule', 90)
    ],
    fragments: fragments.slice(0, 5),
    wontFit: [{ id: C_MIX, title: '新曲混音', estimateMinutes: 90, reason: '沒有連續 90 分的空檔' }]
  }
}

/** Tuesday 11/10 is not planned yet: one item without a time (listed under the header) and one at a set time. */
function sampleSaved(): Saved[] {
  const tomorrow = shiftDate(DATE, 1)
  const item = (title: string, estimateMinutes: number, fixedStart: number | null): NewItem =>
    ({ title, estimateMinutes, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart, repeat: null })
  return [
    { id: 'saved:free:weekly-report', date: tomorrow, item: item('寫週報', 30, null) },
    { id: 'saved:free:dentist', date: tomorrow, item: item('看牙醫', 60, hm(15, 0)) }
  ]
}

function buildScenario(scenario: TimeboxScenario, nowMs: number): State {
  const fragments = sampleFragments(nowMs, IN_DESIGN_BLOCK.includes(scenario))
  const draft = sampleDraft(fragments)
  const state: State = { scenario, draft, fragments: new Map(fragments.map(f => [f.id, f])), cleared: new Set(), plan: null, early: null, proposals: new Map(), arrivals: new Set(),
    saved: sampleSaved(), series: new Map() }
  if (scenario === 'planning') return state
  const { blocks, moved } = layoutDay(draft.focus, draft.fragments, WORK_START)
  const plan: Plan = { revision: 1, blocks, movedToTomorrow: moved, updatedAt: msAt(hm(8, 55)) }
  state.plan = plan
  const block = (id: string) => blocks.find(b => b.id === id)!
  const morning = block(B_MORNING), design = block(`tb-focus-${C_DESIGN}`)
  morning.finishedAt = msAt(hm(9, 53))
  morning.fragmentIds.forEach(id => state.cleared.add(id))
  if (scenario === 'free' || scenario === 'fragment') design.finishedAt = msAt(design.end)
  if (scenario === 'earlyDone') {
    // Timeline after an early finish: the design block ran 40 minutes over (applied replan), 短片試拍 1/2 ended 20 minutes early.
    const lunch = block(B_LUNCH), today = block(B_TODAY), film1 = block(`tb-focus-${C_FILM}-1`), film2 = block(`tb-focus-${C_FILM}-2`)
    Object.assign(design, { end: hm(12, 50), extendedMinutes: 40, finishedAt: msAt(hm(12, 50)) })
    Object.assign(lunch, { start: hm(12, 50), end: hm(13, 40) })
    Object.assign(today, { start: hm(17, 30), end: hm(18, 0) })
    Object.assign(film1, { finishedAt: msAt(hm(15, 50)), earlyMinutes: 20 })
    state.early = { blockId: film1.id, freeUntil: film2.start }
    plan.blocks.sort(byStart)
    Object.assign(plan, { revision: 4, updatedAt: msAt(hm(15, 50)) })
  }
  return state
}

/** Unfinished focus work holds the present until it is completed or extended; otherwise whatever spans now.
 * The user's own items that already ended are records (past time added as-is): they never hold the present. */
function currentOf(blocks: Block[], nowMin: number): Block | null {
  const open = blocks.filter(b => b.finishedAt === null && !b.closed && b.start <= nowMin && !(b.own && b.end <= nowMin)).sort(byStart)
  return open.find(b => b.kind === 'focus') ?? open.find(b => nowMin < b.end) ?? null
}
function statusOf(block: Block, current: Block | null, nowMin: number): DayBlockStatus {
  if (block.finishedAt !== null) return 'done'
  if (block === current) return 'current'
  if (block.closed || block.end <= nowMin) return 'past'
  return 'upcoming'
}
const isUpcoming = (block: Block, current: Block | null, nowMin: number) => statusOf(block, current, nowMin) === 'upcoming'

/** `routines` (opt-in, the previews): the user's 晨間例行 answers `routine.*` and its `routine` blocks join each day read. */
export function createTimeboxMock(options: { scenario?: TimeboxScenario; realNow?: () => number; routines?: RoutineScenario | true } = {}): TimeboxMock {
  const realNow = options.realNow ?? (() => Date.now())
  const listeners = new Set<() => void>()
  let base = 0, realBase = 0, counter = 0
  let state!: State
  const now = () => base + (realNow() - realBase)
  const emit = () => { for (const listener of [...listeners]) listener() }
  const reset = (scenario: TimeboxScenario) => {
    if (!TIMEBOX_SCENARIOS.includes(scenario)) fail(`預覽沒有「${scenario}」這個情境`)
    base = msAt(SCENARIO_AT[scenario]); realBase = realNow()
    state = buildScenario(scenario, base)
  }
  reset(options.scenario ?? 'focus')
  const routines = options.routines ? createRoutineMock({ now, today: DATE, scenario: options.routines === true ? undefined : options.routines, emit: () => emit() }) : null
  /** Any plan an answer carries (a day, a day view, a command's plan or preview) gets that day's routine blocks. */
  const withRoutines = (value: unknown): unknown => {
    if (!routines || !value || typeof value !== 'object') return value
    const isPlan = (entry: unknown): entry is DayPlan => Boolean(entry && typeof entry === 'object' && 'blocks' in entry && 'date' in entry && 'revision' in entry)
    const lay = (plan: DayPlan) => { plan.blocks = [...plan.blocks.filter(b => b.kind !== 'routine'), ...routines.blocksFor(plan.date)].sort(byStart) }
    if (isPlan(value)) lay(value)
    for (const key of ['plan', 'preview'] as const) {
      const inner = (value as Record<string, unknown>)[key]
      if (isPlan(inner)) lay(inner)
    }
    return value
  }
  // The 排程規則 view. The preview lists and edits rules; its planning does not apply them.
  let rules: ScheduleRule[] = [{
    id: 'rule-shop-weekdays', text: '工作（Shop）只在平日做，週末留給新嘗試和個人專案。', effect: { kind: 'projectDays', projectIds: ['shop'], weekdays: [1, 2, 3, 4, 5] },
    summary: '', author: 'user', createdAt: now() - DAY, updatedAt: now() - DAY
  }]
  const projectNames = new Map(SAMPLE_PROJECTS.map(project => [project.id, project.name]))
  const scheduleRules = (): ScheduleRules => ({ rules: rules.map(rule => ({ ...rule, summary: ruleSummary(rule.effect, projectNames) })), projects: SAMPLE_PROJECTS })
  const saveRule = (input: TimeboxProcedures['timebox.saveScheduleRule']['input']): ScheduleRules => {
    let clean: Pick<ScheduleRule, 'text' | 'effect'>
    try { clean = checkScheduleRule({ text: input?.text, effect: input?.effect }, new Set(projectNames.keys())) }
    catch (error) { return fail(error instanceof Error ? error.message : '規則格式不正確。') }
    const at = now()
    if (input.id === undefined) rules = [...rules, { id: `rule-${++counter}`, ...clean, summary: '', author: input.author ?? 'agent', createdAt: at, updatedAt: at }]
    else if (rules.some(rule => rule.id === input.id)) rules = rules.map(rule => rule.id === input.id ? { ...rule, ...clean, author: input.author ?? 'agent', updatedAt: at } : rule)
    else fail('這條規則已經不存在，請重新整理。')
    emit()
    return scheduleRules()
  }
  const removeRule = (id: string): ScheduleRules => {
    if (!rules.some(rule => rule.id === id)) fail('這條規則已經不存在，請重新整理。')
    rules = rules.filter(rule => rule.id !== id)
    emit()
    return scheduleRules()
  }

  let google: GoogleState = 'connected'
  let calendars = SAMPLE_CALENDARS.map(entry => ({ ...entry }))
  let authStarted = false
  const sources = (): CalendarSources => ({
    google,
    error: google === 'needs_reauth' ? REAUTH_ERROR : null,
    calendars: google === 'connected' ? calendars : []
  })
  const selectCalendars = (ids: unknown): CalendarSources => {
    if (google !== 'connected') fail('Google 日曆沒有連上，請先重新連線。')
    if (!Array.isArray(ids)) fail('請指定日曆')
    const unknown = ids.find(id => !calendars.some(entry => entry.id === id))
    if (unknown !== undefined) fail(`找不到日曆「${String(unknown)}」`)
    calendars = calendars.map(entry => ({ ...entry, selected: ids.includes(entry.id) }))
    emit()
    return sources()
  }
  const authStart = () => {
    if (google === 'not_configured') fail('這台主機還沒設定 Google 用戶端。')
    authStarted = true
    return { url: AUTH_URL }
  }
  const authFinish = (address: unknown): CalendarSources => {
    if (google === 'not_configured') fail('這台主機還沒設定 Google 用戶端。')
    if (!authStarted) fail('請先在瀏覽器打開授權頁。')
    let code: string | null = null
    try { code = new URL(String(address ?? '').trim()).searchParams.get('code') } catch { /* not an address */ }
    if (!code) fail('這個網址沒有授權碼，請貼上瀏覽器網址列的完整網址。')
    google = 'connected'; authStarted = false
    emit()
    return sources()
  }

  const needPlan = () => state.plan ?? fail('今天還沒有排行程')
  const bump = () => { const plan = needPlan(); plan.revision += 1; plan.updatedAt = now(); emit() }
  const placed = (blocks: Block[]) => new Set(blocks.flatMap(b => b.fragmentIds))
  const pendingFragments = () => [...state.fragments.values()].filter(f => !state.cleared.has(f.id))
  const waitingIds = () => new Set(pendingFragments().map(f => f.id))

  /** Stored blocks as the day reads them: statuses from the clock, leftover gaps as 空檔. */
  const viewOf = (stored: Block[], revision: number, movedToTomorrow: MovedItem[], updatedAt: number): DayPlan => {
    const nowMin = minuteAt(now()), current = currentOf(stored, nowMin)
    const blocks: DayBlock[] = stored.map(entry => {
      const { closed: _closed, ...block } = entry
      return { ...block, status: statusOf(entry, current, nowMin) }
    })
    const gaps: DayBlock[] = freeBlocks(stored).map(gap => ({
      ...gap, status: !current && gap.start <= nowMin && nowMin < gap.end ? 'current' : gap.end <= nowMin ? 'past' : 'upcoming'
    }))
    return { date: DATE, workStart: WORK_START, workEnd: WORK_END, revision, blocks: [...blocks, ...gaps].sort(byStart), movedToTomorrow, updatedAt }
  }
  const planView = (): DayPlan | null => {
    const plan = state.plan
    return plan ? viewOf(plan.blocks, plan.revision, plan.movedToTomorrow, plan.updatedAt) : null
  }

  const nowView = (): TimeboxNow => {
    const at = now(), nowMin = minuteAt(at)
    const view: TimeboxNow = { at, date: DATE, state: 'none', block: null, next: null, minutesLeft: null, overrunMinutes: null, heldFragmentCount: 0,
      fragments: [], freeUntil: null, staleFragment: null }
    const plan = planView()
    if (!plan || !state.plan) return view
    const current = plan.blocks.find(b => b.status === 'current') ?? null
    view.next = plan.blocks.filter(b => b.kind !== 'free' && b.status === 'upcoming').sort(byStart)[0] ?? null
    const set = (kind: TimeboxNowState, block: DayBlock | null, minutesLeft: number | null = null) => Object.assign(view, { state: kind, block, minutesLeft })
    if (current?.kind === 'focus') {
      const leftMs = msAt(current.end) - at
      const inPlan = placed(state.plan.blocks)
      view.heldFragmentCount = pendingFragments().filter(f => !inPlan.has(f.id) && f.waitingSince >= msAt(current.start) && f.waitingSince <= at).length
      if (leftMs > HEADS_UP_MINUTES * MINUTE) set('focus', current, Math.ceil(leftMs / MINUTE))
      else if (leftMs > 0) set('headsUp', current, Math.ceil(leftMs / MINUTE))
      else if (-leftMs < TIME_UP_MINUTES * MINUTE) set('timeUp', current, 0)
      else { set('overrun', current, 0); view.overrunMinutes = Math.floor(-leftMs / MINUTE) }
    } else if (current?.kind === 'fragment') {
      set('fragment', current, Math.max(0, Math.ceil((msAt(current.end) - at) / MINUTE)))
      view.fragments = current.fragmentIds.map(id => state.fragments.get(id)!).sort((a, b) => a.waitingSince - b.waitingSince)
    } else if (state.early && nowMin < state.early.freeUntil) {
      const { blockId, freeUntil } = state.early
      set('earlyDone', plan.blocks.find(b => b.id === blockId) ?? null)
      view.freeUntil = freeUntil
      view.staleFragment = pendingFragments().filter(f => f.estimateMinutes <= freeUntil - Math.floor(nowMin)).sort((a, b) => a.waitingSince - b.waitingSince)[0] ?? null
    } else set('free', current)
    return view
  }

  const commitPlan = (input: TimeboxProcedures['timebox.commitPlan']['input']): DayPlan => {
    if (!input || input.date !== DATE) fail('預覽只能排 11/9 的行程')
    for (const pick of input.focus ?? []) {
      if (!state.draft.focus.some(c => c.id === pick.id)) fail('找不到這件專注工作，請重新整理後再排')
      if (!Number.isInteger(pick.estimateMinutes) || pick.estimateMinutes <= 0) fail('預估時間要是大於 0 的整數分鐘')
    }
    for (const candidate of state.draft.focus) {
      const pick = input.focus?.find(f => f.id === candidate.id)
      if (pick) Object.assign(candidate, { selected: pick.selected, estimateMinutes: pick.estimateMinutes })
    }
    for (const extra of input.addFocus ?? []) {
      const title = extra.title?.trim()
      if (!title) fail('請輸入要加的專注工作')
      if (!Number.isInteger(extra.estimateMinutes) || extra.estimateMinutes <= 0) fail('預估時間要是大於 0 的整數分鐘')
      state.draft.focus.push({ id: `free:${uid()}`, taskId: null, title, projectName: null, reason: '你在規劃時加的', classSource: 'user', estimateMinutes: extra.estimateMinutes, selected: true, estimateNote: null })
    }
    const from = Math.max(WORK_START, Math.ceil(minuteAt(now()) / 5) * 5)
    const { blocks, moved } = layoutDay(state.draft.focus.filter(c => c.selected), state.draft.fragments.filter(f => !state.cleared.has(f.id)), from)
    state.draft.wontFit = moved
    state.plan = { revision: (state.plan?.revision ?? 0) + 1, blocks, movedToTomorrow: moved, updatedAt: now() }
    state.early = null
    state.proposals.clear()
    emit()
    return planView()!
  }

  const complete = (blockId: string): TimeboxProcedures['timebox.complete']['output'] => {
    const plan = needPlan(), at = now(), nowMin = minuteAt(at)
    const block = plan.blocks.find(b => b.id === blockId) ?? fail('找不到這個時段')
    if (block.kind !== 'focus' && block.kind !== 'fragment') fail('只有專注工作和零碎時段可以按完成')
    if (block.finishedAt !== null) fail('這個時段已經完成了')
    if (block.start > nowMin) fail('這個時段還沒開始')
    block.finishedAt = at
    if (block.kind === 'focus') {
      const early = Math.floor((msAt(block.end) - at) / MINUTE)
      if (early >= 1) {
        block.earlyMinutes = early
        const next = plan.blocks.filter(b => b !== block && b.start >= block.end && b.finishedAt === null).sort(byStart)[0]
        state.early = { blockId: block.id, freeUntil: next?.start ?? WORK_END }
      }
    } else block.fragmentIds.forEach(id => state.cleared.add(id))
    bump()
    return { plan: planView()! }
  }

  type Edit = { type: 'extend'; blockId: string; minutes: number } | { type: 'insert'; minutes: number } | { type: 'drop'; blockId: string }
    /** The user's new item at `slot` (null: it goes to tomorrow). */
    | { type: 'place'; block: Block; slot: { start: number; end: number } | null; note: string }
    /** A dragged edge. */
    | { type: 'resize'; blockId: string; start: number; end: number }

  /** Replans the rest of today: fixed meetings stay, focus keeps its slot unless overlapped, breaks and then fragment blocks move to the first later gap. */
  const propose = (report: string, edit: Edit): ReplanProposal => {
    const plan = needPlan(), at = now(), nowMin = minuteAt(at), minute = Math.floor(nowMin)
    const blocks: Block[] = structuredClone(plan.blocks)
    const current = currentOf(blocks, nowMin)
    const upcoming = (b: Block) => isUpcoming(b, current, nowMin)
    const changed = new Set<Block>(), removed = new Set<Block>(), own = new Set<string>()
    const changes: ReplanChange[] = [], moved: MovedItem[] = [], added: FocusCandidate[] = []
    const change = (b: Block, after: { start: number; end: number } | null, note: string | null, before = { start: b.start, end: b.end }) =>
      changes.push({ blockId: b.id, title: partTitle(b), kind: b.kind, before, after, note, ...(before.start === before.end ? { added: true } : {}) })
    let lead = ''

    if (edit.type === 'extend') {
      if (!Number.isInteger(edit.minutes) || edit.minutes <= 0) fail('請說要延長幾分鐘')
      const target = blocks.find(b => b.id === edit.blockId) ?? fail('找不到這個時段')
      if (target.kind !== 'focus') fail('只有專注工作可以延長')
      if (target !== current && !upcoming(target)) fail('這個時段已經結束了')
      const from = target === current ? Math.max(target.end, minute) : target.end, end = from + edit.minutes
      const hit = blocks.filter(b => b.fixed && b.start >= target.end && b.start < end).sort(byStart)[0]
      if (hit) fail(hit.start > from ? `延長 ${edit.minutes} 分會撞到 ${clock(hit.start)} 的${hit.title}，最多延長 ${hit.start - from} 分` : `${target.title}之後接著${hit.title}，沒辦法延長`)
      if (end > WORK_END) fail(`延長後會超過下班時間 ${clock(WORK_END)}，最多延長 ${Math.max(0, WORK_END - from)} 分`)
      change(target, { start: target.start, end }, `延長 ${end - target.end} 分`)
      target.extendedMinutes = (target.extendedMinutes ?? 0) + (end - target.end)
      target.end = end
      changed.add(target); own.add(target.id)
    } else if (edit.type === 'insert') {
      const id = `free:${uid()}`, title = '插進來的事', from = Math.ceil(nowMin / 5) * 5
      const occupied = blocks.map(b => spanOf(b))
      const { slot } = findSlot(occupied, 'focus', edit.minutes, Math.max(from, WORK_START))
      const block = focusBlock({ id, title }, 1, 1, slot ?? { start: from, end: from })
      own.add(block.id)
      added.push({ id, taskId: null, title, projectName: null, reason: '你回報時插進來的', classSource: 'user', estimateMinutes: edit.minutes, selected: true, estimateNote: null })
      if (slot) { change(block, { start: slot.start, end: slot.end }, `新加入 ${edit.minutes} 分`, { start: slot.start, end: slot.start }); blocks.push(block); changed.add(block); lead = `${title}排在 ${range(slot.start, slot.end)}。` }
      else { change(block, null, `今天沒有連續 ${edit.minutes} 分的空檔`); moved.push({ id, title, estimateMinutes: edit.minutes, reason: `沒有連續 ${edit.minutes} 分的空檔` }); lead = `${title}今天排不下，移到明天。` }
    } else if (edit.type === 'place') {
      const block = edit.block
      own.add(block.id)
      if (edit.slot) {
        change(block, edit.slot, edit.note, { start: edit.slot.start, end: edit.slot.start })
        Object.assign(block, edit.slot)
        blocks.push(block); changed.add(block)
        lead = `${block.title}排在 ${range(block.start, block.end)}。`
      } else {
        change(block, null, edit.note)
        moved.push({ id: block.focusItemId ?? block.id, title: block.title, estimateMinutes: block.end - block.start, reason: edit.note })
        lead = `${block.title}今天排不下，移到明天。`
      }
    } else if (edit.type === 'resize') {
      const target = blocks.find(b => b.id === edit.blockId) ?? fail('找不到這個時段')
      change(target, { start: edit.start, end: edit.end }, `改成 ${edit.end - edit.start} 分`)
      Object.assign(target, { start: edit.start, end: edit.end })
      changed.add(target); own.add(target.id)
      lead = `${partTitle(target)}改成 ${range(edit.start, edit.end)}。`
    } else {
      const target = blocks.find(b => b.id === edit.blockId) ?? fail('找不到這個時段')
      if (target.kind !== 'focus') fail('只有專注工作可以移到明天')
      if (target !== current && !upcoming(target)) fail('這個時段已經結束了')
      const parts = blocks.filter(b => b.kind === 'focus' && b.focusItemId === target.focusItemId && b.start >= target.start && (b === current || upcoming(b)))
      let remaining = 0
      for (const part of parts) {
        own.add(part.id)
        if (part === current && minute > part.start) {
          const left = Math.max(0, part.end - minute)
          remaining += left
          change(part, { start: part.start, end: minute }, left ? `剩下 ${left} 分移到明天` : '今天先停在這裡')
          part.end = minute; part.closed = true; changed.add(part)
        } else {
          remaining += part.end - part.start
          change(part, null, '移到明天')
          removed.add(part)
        }
      }
      remaining ||= target.end - target.start
      moved.push({ id: target.focusItemId ?? target.id, title: target.title, estimateMinutes: remaining, reason: '今天做不完' })
      lead = `${target.title} 剩下的 ${remaining} 分移到明天。`
    }

    function spanOf(b: Block): Span {
      if (b.finishedAt !== null) return { start: b.start, end: Math.max(b.start, Math.ceil(minuteAt(b.finishedAt))), kind: b.kind }
      if (b === current && b.kind === 'focus' && !changed.has(b)) return { start: b.start, end: Math.max(b.end, minute), kind: b.kind }
      return { start: b.start, end: b.end, kind: b.kind }
    }
    const clashes = (b: Block, o: Block) => {
      const s = spanOf(o)
      return changed.has(o)
        ? b.start < s.end + leadInto(b.kind) && s.start < b.end + leadInto(s.kind)
        : b.start < s.end && s.start < b.end
    }
    const live = blocks.filter(b => !removed.has(b))
    const rank: Record<DayBlockKind, number> = { focus: 0, break: 1, fragment: 2, meeting: 3, free: 4, routine: 5 }
    const movable = live.filter(b => !b.fixed && !changed.has(b) && b !== current && upcoming(b)).sort((a, b) => rank[a.kind] - rank[b.kind] || byStart(a, b))
    const settled = live.filter(b => !movable.includes(b))
    for (const b of movable) {
      if (!settled.some(o => clashes(b, o))) { settled.push(b); continue }
      const length = b.end - b.start
      const { slot, tight } = findSlot(settled.map(spanOf), b.kind, length, Math.max(b.start, minute))
      if (slot) {
        const note = b.kind === 'fragment' && tight
          ? `${range(tight.start, tight.end)} ${tight.end - tight.start < length ? `只剩 ${tight.end - tight.start} 分` : '扣掉前後緩衝'}，放不下` : null
        change(b, { start: slot.start, end: slot.end }, note)
        b.start = slot.start; b.end = slot.end
        changed.add(b); settled.push(b)
      } else {
        change(b, null, `今天剩下的空檔放不下 ${length} 分`)
        removed.add(b)
        if (b.kind !== 'break') moved.push({ id: b.kind === 'focus' ? b.focusItemId ?? b.id : b.id, title: b.title, estimateMinutes: length, reason: `沒有連續 ${length} 分的空檔` })
      }
    }

    changes.sort((a, b) => byStart(a.before, b.before))
    const others = changes.filter(c => !own.has(c.blockId))
    const steady = others.filter(c => c.kind === 'focus' || c.kind === 'meeting')
    const fragmentsToday = others.filter(c => c.kind === 'fragment' && c.after), fragmentsLater = others.filter(c => c.kind === 'fragment' && !c.after)
    const period = (start: number) => start < hm(12, 0) ? '上午' : start < hm(14, 0) ? '中午' : start < hm(17, 0) ? '下午' : '傍晚'
    const summary = lead
      + (steady.length ? steady.map(c => c.after ? `${c.title} 挪到 ${clock(c.after.start)}。` : `${c.title} 移到明天。`).join('') : `${edit.type === 'drop' ? '其他' : ''}專注工作和會議不動。`)
      + (fragmentsToday.length ? `零碎工作挪到${period(fragmentsToday[0].after!.start)}的空檔，仍在今天內。` : '')
      + (fragmentsLater.length ? `${fragmentsLater.map(c => c.title).join('、')}今天放不下，移到明天。` : '')
    const changedIds = new Set(changes.map(c => c.blockId))
    const kept = blocks.filter(b => !removed.has(b))
    const unchanged = kept.filter(b => b !== current && !changedIds.has(b.id) && upcoming(b)).sort(byStart)
      .map(b => ({ blockId: b.id, title: partTitle(b), kind: b.kind, start: b.start, end: b.end }))
    const proposal: ReplanProposal = { id: `replan-${++counter}`, date: DATE, report, reportedAt: at, baseRevision: plan.revision, summary, changes, unchanged }
    state.proposals.set(proposal.id, { proposal, blocks: kept.sort(byStart), moved, added, seen: waitingIds(), joined: [] })
    return proposal
  }

  /** The focus block a sentence is about: the one running now, else the next one. */
  const focusTarget = (): Block => {
    const plan = needPlan(), nowMin = minuteAt(now()), current = currentOf(plan.blocks, nowMin)
    if (current?.kind === 'focus') return current
    return plan.blocks.filter(b => b.kind === 'focus' && isUpcoming(b, current, nowMin)).sort(byStart)[0] ?? fail('今天沒有可以調整的專注工作')
  }

  const report = (text: string): ReplanProposal => {
    const sentence = text?.trim()
    if (!sentence) fail('請用一句話說發生什麼事')
    const numerals: Record<string, number> = { 一: 1, 兩: 2, 二: 2, 三: 3 }
    const digits = sentence.match(/(\d+(?:\.\d+)?)\s*(?:個)?\s*(小時|分)/), words = sentence.match(/([一兩二三])\s*(?:個)?\s*小時/)
    const minutes = /半小時/.test(sentence) ? 30
      : digits ? Math.round(Number(digits[1]) * (digits[2] === '小時' ? 60 : 1))
        : words ? numerals[words[1]] * 60 : null
    if (sentence.includes('插')) return propose(sentence, { type: 'insert', minutes: minutes || 60 })
    if (sentence.includes('做不完')) return propose(sentence, { type: 'drop', blockId: focusTarget().id })
    return propose(sentence, { type: 'extend', blockId: focusTarget().id, minutes: minutes || 20 })
  }

  const applyReplan = (proposalId: string): DayPlan => {
    const plan = needPlan()
    const pending = state.proposals.get(proposalId) ?? fail('找不到這份重排，請重新回報。')
    if (pending.proposal.baseRevision !== plan.revision) fail('行程已經變了，請重新回報。', STALE_PROPOSAL)
    if (pendingFragments().some(f => !pending.seen.has(f.id))) fail('排的時候又進來新的零碎工作，這份預覽已經過期。', STALE_PROPOSAL)
    state.proposals.delete(proposalId)
    plan.blocks = pending.blocks
    plan.movedToTomorrow = [...plan.movedToTomorrow, ...pending.moved]
    state.draft.focus.push(...pending.added)
    bump()
    return planView()!
  }

  const freedGap = () => {
    const view = nowView()
    if (view.state !== 'earlyDone' || view.freeUntil === null) fail('現在沒有提早空出來的時間')
    return { freeUntil: view.freeUntil, start: Math.floor(minuteAt(view.at)) }
  }

  const startNext = (): DayPlan => {
    const plan = needPlan(), { start } = freedGap()
    const next = plan.blocks.filter(b => b.kind === 'focus' && b.finishedAt === null && !b.closed && b.start > start).sort(byStart)[0] ?? fail('今天沒有下一盒專注工作')
    const end = start + (next.end - next.start)
    const hit = plan.blocks.find(b => b !== next && b.finishedAt === null && !b.closed && b.start < end && start < b.end)
    if (hit) fail(`提前開始會撞到 ${clock(hit.start)} 的${hit.title}`)
    next.start = start; next.end = end
    plan.blocks.sort(byStart)
    state.early = null
    bump()
    return planView()!
  }

  const pullFragment = (fragmentId: string): DayPlan => {
    const plan = needPlan(), { start, freeUntil } = freedGap()
    const fragment = state.fragments.get(fragmentId)
    if (!fragment || state.cleared.has(fragmentId)) fail('找不到這件零碎工作')
    const item: FragmentItem = fragment
    if (start + item.estimateMinutes > freeUntil) fail(`這件要 ${item.estimateMinutes} 分，空檔只到 ${clock(freeUntil)}`)
    const home = plan.blocks.find(b => b.kind === 'fragment' && b.finishedAt === null && b.fragmentIds.includes(fragmentId))
    if (home) {
      const rest = home.fragmentIds.filter(id => id !== fragmentId).map(id => state.fragments.get(id)!)
      if (rest.length) Object.assign(home, fragmentBlock(home.id, rest, home.start))
      else plan.blocks = plan.blocks.filter(b => b !== home)
    }
    plan.blocks = [...plan.blocks, fragmentBlock(`tb-fragments-pulled-${++counter}`, [item], start)].sort(byStart)
    bump()
    return planView()!
  }

  const reclassify = (itemId: string): { ok: true } => {
    if (!state.draft.focus.some(c => c.id === itemId) && !state.fragments.has(itemId)) fail('找不到這個項目')
    return { ok: true }
  }

  // ─── Adding and editing from the day panel (screens 8–11) ──────────────────

  /** Reads one sentence. Two canvas sentences answer as boards 8 and 11 show; anything else gets its minutes and the defaults. */
  const guessItem = (text: string): NewItem => {
    const sentence = (text ?? '').trim()
    if (sentence.includes('整理客戶提案')) {
      return { title: '整理客戶提案', estimateMinutes: 90, priority: 'high', deadline: { kind: 'time', minute: hm(17, 0) }, complexity: 'medium', fixedStart: null, repeat: null }
    }
    if (sentence.includes('晨間寫作')) {
      return { title: '晨間寫作', estimateMinutes: 45, priority: 'normal', deadline: { kind: 'today' }, complexity: 'high', fixedStart: hm(9, 30),
        repeat: { freq: 'weekly', interval: 1, weekdays: [1], ends: { kind: 'never' } } }
    }
    const numerals: Record<string, number> = { 一: 1, 兩: 2, 二: 2, 三: 3 }
    const digits = sentence.match(/(\d+(?:\.\d+)?)\s*(?:個)?\s*(小時|鐘頭|分鐘|分)/), half = sentence.match(/半\s*(?:個)?\s*(?:小時|鐘頭)/)
    const words = sentence.match(/([一兩二三])\s*(?:個)?\s*(?:小時|鐘頭)/)
    const phrase = half?.[0] ?? digits?.[0] ?? words?.[0] ?? null
    const minutes = half ? 30 : digits ? Math.round(Number(digits[1]) * (/小時|鐘頭/.test(digits[2]) ? 60 : 1)) : words ? numerals[words[1]] * 60 : null
    const title = (phrase ? sentence.replace(phrase, '') : sentence).replace(/^[\s，,、。]+|[\s，,、。]+$/g, '') || sentence
    return { title, estimateMinutes: minutes && minutes >= 5 ? Math.min(minutes, 600) : 60, priority: 'normal', deadline: { kind: 'today' }, complexity: 'medium', fixedStart: null, repeat: null }
  }

  const ownBlock = (item: NewItem, slot: { start: number; end: number }, seriesId: string | null): Block => ({
    ...blank(`tb-own-${++counter}`, 'focus', item.title, slot.start, slot.end),
    focusItemId: `own:${counter}`, fixed: item.fixedStart !== null, own: true,
    priority: item.priority, deadline: item.deadline, complexity: item.complexity,
    seriesId, repeat: item.repeat
  })
  const restBlock = (start: number, end: number): Block => ({ ...blank(`tb-rest-${++counter}`, 'break', '休息', start, end), calendarEventId: null, rest: true, own: true })

  const applied = (block: Block, note: string): TimeboxEditResult => {
    const plan = needPlan()
    plan.blocks = [...plan.blocks, block].sort(byStart)
    bump()
    return { kind: 'applied', plan: planView()!, note }
  }

  /** A pending edit as the host answers it: the day after 套用 drawn on the calendar, what joined, what was rebuilt. */
  const edited = (proposal: ReplanProposal, extra: { joined?: string[]; warnings?: string[]; replaced?: Pending | null }): TimeboxEditResult => {
    const pending = state.proposals.get(proposal.id)!
    const plan = needPlan()
    pending.joined = extra.joined ?? []
    const arrivedSince = extra.replaced ? pending.joined.filter(id => !extra.replaced!.joined.includes(id)).length : 0
    const fragmentBlock = pending.blocks.find(b => b.kind === 'fragment' && b.fragmentIds.some(id => pending.joined.includes(id)))
    Object.assign(proposal, {
      preview: viewOf(pending.blocks, plan.revision, [...plan.movedToTomorrow, ...pending.moved], plan.updatedAt),
      arrivedFragmentIds: pending.joined,
      warnings: extra.warnings ?? [],
      rebuiltNote: !extra.replaced ? null
        : arrivedSince && fragmentBlock ? `排的時候又進來 ${arrivedSince} 件零碎工作，已一起排進${calendarTime(fragmentBlock.start)}`
          : extra.replaced.proposal.baseRevision !== plan.revision ? '排的時候行程有變動，已照最新的重新排過' : null
    })
    return { kind: 'proposal', proposal }
  }

  /** Board 9: 整理客戶提案 (90 分, 17:00 前) after the client meeting, a 15-minute rest after 2.5 hours of work,
   * 短片試拍 1/2 later and 2/2 to tomorrow; the oldest waiting fragment (and any that arrive later) joins 1:10. */
  const clientProposal = (item: NewItem, replaced: Pending | null): TimeboxEditResult | null => {
    const plan = needPlan()
    const blocks: Block[] = structuredClone(plan.blocks)
    const find = (id: string) => blocks.find(b => b.id === id && b.finishedAt === null && !b.closed)
    const today = find(B_TODAY), film1 = find(`tb-focus-${C_FILM}-1`), film2 = find(`tb-focus-${C_FILM}-2`)
    if (!today || !film1 || !film2 || film1.start !== hm(15, 10)) return null
    const inPlan = placed(blocks)
    const waiting = pendingFragments().filter(f => !inPlan.has(f.id)).sort((a, b) => a.waitingSince - b.waitingSince)
    const joined = waiting.filter((f, index) => index === 0 || state.arrivals.has(f.id))
    Object.assign(today, fragmentBlock(today.id, [...today.fragmentIds.map(id => state.fragments.get(id)!), ...joined], today.start))
    const own = ownBlock(item, { start: hm(15, 10), end: hm(16, 40) }, null)
    const rest = restBlock(hm(16, 40), hm(16, 55))
    const before1 = { start: film1.start, end: film1.end }, before2 = { start: film2.start, end: film2.end }
    Object.assign(film1, { start: hm(16, 55), end: hm(17, 55) })
    const kept = [...blocks.filter(b => b !== film2), own, rest].sort(byStart)
    const changes: ReplanChange[] = [
      { blockId: own.id, title: own.title, kind: 'focus', before: { start: own.start, end: own.start }, after: { start: own.start, end: own.end }, note: '會議後第一個放得下 90 分的位置', added: true },
      { blockId: rest.id, title: '休息', kind: 'break', before: { start: rest.start, end: rest.start }, after: { start: rest.start, end: rest.end }, note: '連續 2.5 小時後', added: true },
      { blockId: film1.id, title: partTitle(film1), kind: 'focus', before: before1, after: { start: film1.start, end: film1.end }, note: null },
      { blockId: film2.id, title: partTitle(film2), kind: 'focus', before: before2, after: null, note: '今天剩下的時間放不下' }
    ]
    const nowMin = minuteAt(now()), current = currentOf(kept, nowMin)
    const touched = new Set(changes.map(c => c.blockId))
    const unchanged = kept.filter(b => b !== current && !touched.has(b.id) && isUpcoming(b, current, nowMin))
      .map(b => ({ blockId: b.id, title: partTitle(b), kind: b.kind, start: b.start, end: b.end }))
    const proposal: ReplanProposal = {
      id: `replan-${++counter}`, date: DATE, report: `加入「${item.title}」`, reportedAt: now(), baseRevision: plan.revision,
      summary: '整理客戶提案排在會議後的 3:10，17:00 前完成；連續 2.5 小時後休息 15 分。短片試拍 1/2 挪到 4:55，2/2 今天放不下，移到明天。',
      changes, unchanged
    }
    const moved: MovedItem[] = [{ id: film2.focusItemId ?? film2.id, title: partTitle(film2), estimateMinutes: before2.end - before2.start, reason: '今天剩下的時間放不下' }]
    state.proposals.set(proposal.id, { proposal, blocks: kept, moved, added: [], seen: waitingIds(), joined: [] })
    return edited(proposal, { joined: joined.map(f => f.id), replaced })
  }

  const takeReplaced = (replaces: unknown): Pending | null => {
    if (typeof replaces !== 'string') return null
    const pending = state.proposals.get(replaces) ?? null
    state.proposals.delete(replaces)
    return pending
  }

  const addItem = (input: TimeboxProcedures['timebox.addItem']['input']): TimeboxEditResult => {
    const item = input?.item ?? fail('請輸入要做什麼')
    const title = item.title?.trim()
    if (!title) fail('請輸入要做什麼')
    if (!Number.isInteger(item.estimateMinutes) || item.estimateMinutes < 5 || item.estimateMinutes > 600) fail('時長要是 5–600 分的整數')
    if (item.repeat?.ends.kind === 'on' && item.repeat.ends.date < (input.date ?? DATE)) fail(REPEAT_ENDS_EARLY)
    if (!planned(input.date)) return saveFor(input.date ?? DATE, { ...item, title })
    const plan = needPlan()
    const replaced = takeReplaced(input.replaces)
    const nowMin = minuteAt(now()), current = currentOf(plan.blocks, nowMin)
    const entry: NewItem = { ...item, title }
    let seriesId: string | null = null
    if (entry.repeat) {
      // A repeat starts today; a set time earlier today still puts today's occurrence on the plan (recorded as-is).
      const first = firstHit(entry.repeat, DATE) ?? fail('這個重複規則之後不會再發生。')
      // Later days show it through their projections; today's occurrence goes on the plan.
      const series = remember(DATE, entry)
      if (first !== DATE) { emit(); return { kind: 'scheduled', firstDate: first, note: `已建立，從 ${dateLabel(first)}開始` } }
      seriesId = series.id
    }
    if (title.includes('整理客戶提案') && entry.estimateMinutes === 90 && entry.fixedStart === null && !entry.repeat) {
      const fixture = clientProposal(entry, replaced)
      if (fixture) return fixture
    }
    const length = entry.estimateMinutes
    if (entry.fixedStart !== null) {
      const slot = { start: entry.fixedStart, end: entry.fixedStart + length }
      if (slot.end > 24 * 60) fail(PAST_DAY_END)
      // Past time is recorded as-is and may overlap; only the part after now makes room.
      const from = Math.max(slot.start, Math.floor(nowMin))
      const hits = from >= slot.end ? [] : plan.blocks.filter(b => !b.closed && b.start < slot.end && from < b.end)
      const blocked = hits.find(b => b.fixed || b.finishedAt !== null || b === current)
      if (blocked) fail(`${calendarTime(blocked.start)}有${partTitle(blocked)}，換個時間`)
      const block = ownBlock(entry, slot, seriesId)
      if (!hits.length) return applied(block, `已加入 ${calendarRange(slot.start, slot.end)}`)
      return edited(propose(`加入「${title}」`, { type: 'place', block, slot, note: `你指定的 ${shortTime(slot.start)}` }), { replaced })
    }
    const from = Math.max(WORK_START, Math.ceil(nowMin / 5) * 5)
    const { slot } = findSlot(plan.blocks, 'focus', length, from)
    const deadline = entry.deadline.kind === 'time' ? entry.deadline.minute : null
    const block = ownBlock(entry, slot ?? { start: from, end: from + length }, seriesId)
    if (slot && (deadline === null || slot.end <= deadline)) return applied(block, `已加入 ${calendarRange(slot.start, slot.end)}`)
    if (!slot) return edited(propose(`加入「${title}」`, { type: 'place', block, slot: null, note: `今天沒有連續 ${length} 分的空檔` }), { replaced })
    return edited(propose(`加入「${title}」`, { type: 'place', block, slot, note: '最早放得下的位置' }), { replaced, warnings: [`趕不上 ${shortTime(deadline!)}`] })
  }

  const resizeBlock = (input: TimeboxProcedures['timebox.resizeBlock']['input']): TimeboxEditResult => {
    if (!input) fail(NOT_FOUND)
    if (!planned(input.date)) return resizeOn(input.date ?? DATE, input)
    const plan = needPlan()
    const { blockId, start, end, scope } = input
    const block = plan.blocks.find(b => b.id === blockId) ?? fail(NOT_FOUND)
    const nowMin = minuteAt(now()), current = currentOf(plan.blocks, nowMin)
    if (block.kind === 'meeting' || (block.fixed && !block.own)) fail('會議屬於日曆，不能在這裡拖。')
    // The user's own items resize anywhere in the day, past included (done ones never); other blocks only while upcoming or current, and not into the past.
    const status = statusOf(block, current, nowMin)
    if (status === 'done') fail('已經結束的時段不能調整。')
    if (!block.own && status === 'past') fail('已經過去的時段不能調整。')
    if (![start, end].every(value => Number.isInteger(value) && value % 5 === 0 && value >= 0 && value <= 24 * 60)) fail('時間要對齊 5 分。')
    if (end - start < 10) fail('最短 10 分。')
    if (block === current && start !== block.start) fail('進行中的時段只能拉下緣。')
    if (!block.own && block !== current && start < Math.floor(nowMin)) fail('不能拉到已經過去的時間。')
    if (block.seriesId && !scope) fail(SCOPE_HELP, SCOPE_REQUIRED)
    const replaced = takeReplaced(input.replaces)
    const from = block.own ? Math.max(start, Math.floor(nowMin)) : start
    const hits = from >= end ? [] : plan.blocks.filter(b => b !== block && !b.closed && b.start < end && from < b.end)
    const blocked = hits.find(b => b.fixed || b.finishedAt !== null || b === current)
    if (blocked) fail(`會撞到${calendarTime(blocked.start)}的${partTitle(blocked)}`)
    if (!hits.length) {
      Object.assign(block, { start, end })
      plan.blocks.sort(byStart)
      bump()
      return { kind: 'applied', plan: planView()!, note: `已改成 ${end - start} 分` }
    }
    return edited(propose(`「${partTitle(block)}」改成 ${end - start} 分`, { type: 'resize', blockId, start, end }), { replaced })
  }

  const removeBlock = (input: TimeboxProcedures['timebox.removeBlock']['input']): DayPlan => {
    if (!input) fail(NOT_FOUND)
    if (!planned(input.date)) return removeOn(input.date ?? DATE, input)
    const plan = needPlan()
    const block = plan.blocks.find(b => b.id === input.blockId) ?? fail(NOT_FOUND)
    if (!block.own && !block.rest) fail('只能刪除自己加的時段和休息。Atelier 任務請用「今天不做」。')
    if (block.finishedAt !== null) fail('已經完成的時段不能刪除。')
    if (block.seriesId && !input.scope) fail(SCOPE_HELP, SCOPE_REQUIRED)
    const series = block.seriesId ? state.series.get(block.seriesId) : undefined
    if (series && input.scope) editSeries(series, DATE, input.scope, null)
    plan.blocks = plan.blocks.filter(b => b !== block)
    bump()
    return planView()!
  }

  // ─── Any day (desktop day panel): projections of days not planned yet ─────

  const seriesOn = (date: string) => [...state.series.values()].filter(entry =>
    !entry.skip.has(date) && (entry.until === null || date <= entry.until) && entry.item.repeat !== null && occursOn(entry.item.repeat, entry.start, date))
  const savedBlock = (id: string, item: NewItem, status: DayBlockStatus, seriesId: string | null): DayBlock => {
    const start = item.fixedStart!
    return { ...blank(id, 'focus', item.title, start, start + item.estimateMinutes), status, calendarEventId: null, fixed: true, own: true,
      focusItemId: `own:${id}`, priority: item.priority, deadline: item.deadline, complexity: item.complexity, seriesId, repeat: item.repeat }
  }
  const unplacedOf = (id: string, item: NewItem, seriesId?: string): UnplacedItem => ({
    id, title: item.title, estimateMinutes: item.estimateMinutes, priority: item.priority, deadline: item.deadline, complexity: item.complexity,
    ...(seriesId && item.repeat ? { seriesId, repeat: item.repeat } : {})
  })

  /** A day not planned yet: its meetings and lunch, set-time repeats and saved items; ids are stable across reads. Nothing is written. */
  const projection = (date: string): DayView => {
    const nowMin = minuteAt(now())
    const status = (end: number): DayBlockStatus => date < DATE || (date === DATE && end <= nowMin) ? 'past' : 'upcoming'
    // The host's projection ids: meeting:<eventId>, lunch, occ:<seriesId>, saved:<itemId>.
    const weekdayOf = dateWeekday(date)
    const blocks: DayBlock[] = [
      ...weekdayOf >= 1 && weekdayOf <= 5 ? [calendarBlock('meeting:gcal-evt-standup', 'meeting', '站會', hm(10, 0), hm(10, 30), 'gcal-evt-standup')] : [],
      { ...calendarBlock('lunch', 'break', '午餐', hm(12, 10), hm(13, 0), 'gcal-evt-lunch'), calendarEventId: null },
      ...date === DATE ? [calendarBlock('meeting:gcal-evt-client', 'meeting', '客戶會議', hm(14, 0), hm(15, 0), 'gcal-evt-client')] : []
    ].map(block => ({ ...block, status: status(block.end) }))
    const unplaced: UnplacedItem[] = []
    for (const saved of state.saved.filter(entry => entry.date === date)) {
      if (saved.item.fixedStart === null) unplaced.push(unplacedOf(saved.id, saved.item))
      else blocks.push(savedBlock(saved.id, saved.item, status(saved.item.fixedStart + saved.item.estimateMinutes), null))
    }
    for (const entry of seriesOn(date)) {
      if (entry.item.fixedStart === null) unplaced.push(unplacedOf(`occ:${entry.id}`, entry.item, entry.id))
      else blocks.push(savedBlock(`occ:${entry.id}`, entry.item, status(entry.item.fixedStart + entry.item.estimateMinutes), entry.id))
    }
    const plan: DayPlan = { date, workStart: WORK_START, workEnd: WORK_END, revision: 0, blocks: blocks.sort(byStart), movedToTomorrow: [], updatedAt: now() }
    return { date, planned: false, plan, unplaced }
  }
  const dayView = (date: string): DayView => {
    const plan = date === DATE ? planView() : null
    return plan ? { date, planned: true, plan, unplaced: [] } : projection(date)
  }
  /** Today with a plan is edited in place; every other day (and today before planning) through its saved items. */
  const planned = (date: string | undefined) => (date ?? DATE) === DATE && state.plan !== null

  const remember = (start: string, item: NewItem): Series => {
    const entry: Series = { id: `series-${++counter}`, item, start, until: null, skip: new Set() }
    state.series.set(entry.id, entry)
    return entry
  }
  /** A series occurrence on a day not planned yet: `occ:<seriesId>`, only on a day the series falls on. */
  const occurrence = (blockId: string, date: string): Series | null => {
    const entry = blockId.startsWith('occ:') ? state.series.get(blockId.slice(4)) : undefined
    return entry && seriesOn(date).includes(entry) ? entry : null
  }
  /** What the host says about the rest of a projection: meetings belong to the calendar, lunch waits for planning. */
  const unplannedRefusal = (blockId: string, what: 'resize' | 'remove'): never =>
    blockId.startsWith('meeting:') ? fail(what === 'resize' ? '會議屬於日曆，不能在這裡拖。' : '會議屬於日曆，不能在這裡刪除。')
      : blockId === 'lunch' ? fail(LUNCH_UNPLANNED) : fail(NOT_FOUND)
  /** 只有這次 / 這次和之後 / 全部 on a series from `date`: `change` is the new item for the edited occurrences, null removes them. */
  const editSeries = (entry: Series, date: string, scope: RepeatScope, change: NewItem | null) => {
    if (scope === 'all') { if (change) entry.item = change; else state.series.delete(entry.id); return }
    if (scope === 'following') {
      entry.until = shiftDate(date, -1)
      if (change) state.series.set(`series-${++counter}`, { id: `series-${counter}`, item: change, start: date, until: null, skip: new Set() })
      return
    }
    entry.skip.add(date)
    if (change) state.saved.push({ id: `saved:free:${++counter}`, date, item: { ...change, repeat: null } })
  }

  /** A day not planned yet, or a past one: the item is saved for it (a past day needs a set time) and nothing else changes. */
  const saveFor = (date: string, item: NewItem): TimeboxEditResult => {
    const past = date < DATE
    if (past && item.fixedStart === null) fail(PAST_NEEDS_TIME)
    if (item.fixedStart !== null && item.fixedStart + item.estimateMinutes > 24 * 60) fail(PAST_DAY_END)
    if (item.repeat) {
      const first = firstHit(item.repeat, date) ?? fail('這個重複規則之後不會再發生。')
      remember(first, item)
      emit()
      return { kind: 'scheduled', firstDate: first, note: `已建立，從 ${dateLabel(first)}開始` }
    }
    state.saved.push({ id: `saved:free:${++counter}`, date, item })
    emit()
    const note = item.fixedStart === null ? `已加入 ${monthDay(date)}，排計畫時放進去`
      : `已加入 ${monthDay(date)} ${calendarRange(item.fixedStart, item.fixedStart + item.estimateMinutes)}`
    return { kind: 'scheduled', firstDate: date, note }
  }

  const resizeOn = (date: string, input: TimeboxProcedures['timebox.resizeBlock']['input']): TimeboxEditResult => {
    const { blockId, start, end, scope } = input
    if (![start, end].every(value => Number.isInteger(value) && value % 5 === 0 && value >= 0 && value <= 24 * 60)) fail('時間要對齊 5 分。')
    if (end - start < 10) fail('最短 10 分。')
    const note = `已改成 ${end - start} 分`
    const saved = state.saved.find(entry => entry.id === blockId && entry.date === date)
    if (saved) {
      if (saved.item.fixedStart === null) fail(NO_TIME_YET)
      saved.item = { ...saved.item, fixedStart: start, estimateMinutes: end - start }
      emit()
      return { kind: 'applied', plan: projection(date).plan, note }
    }
    const entry = occurrence(blockId, date)
    if (!entry) return unplannedRefusal(blockId, 'resize')
    if (entry.item.fixedStart === null) fail(NO_TIME_YET)
    if (!scope) fail(SCOPE_HELP, SCOPE_REQUIRED)
    editSeries(entry, date, scope, { ...entry.item, fixedStart: start, estimateMinutes: end - start })
    emit()
    return { kind: 'applied', plan: projection(date).plan, note }
  }

  const removeOn = (date: string, input: TimeboxProcedures['timebox.removeBlock']['input']): DayPlan => {
    const saved = state.saved.find(entry => entry.id === input.blockId && entry.date === date)
    if (saved) state.saved = state.saved.filter(entry => entry !== saved)
    else {
      const entry = occurrence(input.blockId, date)
      if (!entry) return unplannedRefusal(input.blockId, 'remove')
      if (!input.scope) fail(SCOPE_HELP, SCOPE_REQUIRED)
      editSeries(entry, date, input.scope, null)
    }
    emit()
    return projection(date).plan
  }

  const arriveFragment = (): FragmentItem => {
    const index = ++counter
    const fragment: FragmentItem = { id: `interaction:ask-preview-arrived-${index}`, sourceKind: 'interaction', sourceId: `ask-preview-arrived-${index}`,
      title: '回覆設計稿意見', projectId: 'atelier', projectName: 'Atelier', taskId: null, conversationId: 'conv-atelier', estimateMinutes: 5, due: 'today', waitingSince: now(), blocking: false }
    state.fragments.set(fragment.id, fragment)
    state.arrivals.add(fragment.id)
    emit()
    return structuredClone(fragment)
  }

  const answer = (path: string, input: unknown): unknown => {
    const args = (input ?? {}) as Record<string, unknown>
    const date = typeof args.date === 'string' ? args.date : undefined
    switch (path) {
      case 'timebox.planningDraft': return date && date !== DATE ? fail('預覽只有 11/9 的資料') : state.draft
      case 'timebox.commitPlan': return commitPlan(input as TimeboxProcedures['timebox.commitPlan']['input'])
      case 'timebox.day': return date && date !== DATE ? null : planView()
      case 'timebox.now': return nowView()
      case 'timebox.complete': return complete(String(args.blockId ?? ''))
      case 'timebox.extend': return propose(`還要 ${Number(args.minutes)} 分`, { type: 'extend', blockId: String(args.blockId ?? ''), minutes: Number(args.minutes) })
      case 'timebox.report': return report(typeof args.text === 'string' ? args.text : '')
      case 'timebox.applyReplan': return applyReplan(String(args.proposalId ?? ''))
      case 'timebox.discardReplan': {
        if (!state.proposals.delete(String(args.proposalId ?? ''))) fail('找不到這份重排，請重新回報。')
        return { discarded: true }
      }
      case 'timebox.startNext': return startNext()
      case 'timebox.pullFragment': return pullFragment(String(args.fragmentId ?? ''))
      case 'timebox.reclassify': return reclassify(String(args.itemId ?? ''))
      case 'timebox.guessItem': return guessItem(typeof args.text === 'string' ? args.text : '')
      case 'timebox.dayView': return date ? dayView(date) : fail('請指定日期')
      case 'timebox.addItem': return addItem(input as TimeboxProcedures['timebox.addItem']['input'])
      case 'timebox.resizeBlock': return resizeBlock(input as TimeboxProcedures['timebox.resizeBlock']['input'])
      case 'timebox.removeBlock': return removeBlock(input as TimeboxProcedures['timebox.removeBlock']['input'])
      case 'timebox.calendarSources': return sources()
      case 'timebox.selectCalendars': return selectCalendars(args.calendarIds)
      case 'timebox.googleAuthStart': return authStart()
      case 'timebox.googleAuthFinish': return authFinish(args.address)
      case 'timebox.scheduleRules': return scheduleRules()
      case 'timebox.saveScheduleRule': return saveRule(input as TimeboxProcedures['timebox.saveScheduleRule']['input'])
      case 'timebox.removeScheduleRule': return removeRule(String(args.id ?? ''))
      default: return fail(`預覽沒有 ${path}`)
    }
  }

  return {
    handles: path => path.startsWith('timebox.') || Boolean(routines?.handles(path)),
    call: async (path, input) => routines?.handles(path) ? routines.call(path, input) : withRoutines(structuredClone(answer(path, input))),
    routines,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    setScenario: scenario => { reset(scenario); emit() },
    scenario: () => state.scenario,
    now,
    arriveFragment,
    setGoogle: next => {
      if (!GOOGLE_STATES.includes(next)) fail(`預覽沒有「${next}」這個連線狀態`)
      google = next; authStarted = false
      emit()
    }
  }
}
