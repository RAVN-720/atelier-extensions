import policy from './status.json'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * The rows `projectTimeline.read` returns, narrowed to what the timeline reads.
 * The view never imports Atelier's core; these mirror the host's shapes.
 */
export interface TimelineProjectInput {
  id: string
  name: string
  kind?: string | null
  status?: string | null
  /** A `data:image/` favicon only; the view's frame loads no other images. */
  faviconUrl?: string | null
}
export interface TimelineBlocker { status: string }
export interface TimelineTaskInput {
  id: string
  projectId: string | null
  title: string
  status: string
  escalation?: unknown
  blockedBy?: TimelineBlocker[] | null
  createdAt: number
  completedAt?: number | null
  dueDate?: string | null
  startAt?: number | null
  sortOrder: number
  updatedAt: number
  parentTaskId?: string | null
  /** The sub-project it sits on; absent on hosts before sub-projects, null (or an unknown node) for 未分組. */
  subProjectId?: string | null
}
/**
 * One node of a project's sub-project tree, as `projectTimeline.read` returns it
 * (Atelier's `SubProject`, src/shared/contracts/sub-projects.ts, narrowed to what the timeline reads).
 */
export interface TimelineSubProjectInput {
  id: string
  projectId: string
  /** Another node of the same project; null sits directly under the project. */
  parentId: string | null
  name: string
  /** Shorter text shown in place of `name`; null uses `name`. */
  prefix?: string | null
  sortOrder: number
  createdAt: number
}
export interface TimelineItemInput {
  id: string
  running?: boolean
  turn?: string | null
  progress?: { done?: number; total?: number } | null
  needsAttention?: boolean
  attentionSuppressed?: boolean
  hasError?: boolean
  currentStages?: Array<{ state: string }> | null
  currentStage?: { escalation?: unknown } | null
  blockedBy?: TimelineBlocker[] | null
  /** True while a form waits on the user. */
  askUserRequest?: boolean
  /** The member a human stage is handed to; null or absent = nobody named (pre-multi-user hosts). */
  humanAssignee?: { memberId: string } | null
}
type Project = TimelineProjectInput
type Task = TimelineTaskInput
type OverlayTaskItem = TimelineItemInput

/** The page reads as the primary admin, as the host's PRIMARY_ADMIN_VIEWER (src/shared/stage-assignee.ts). */
const PRIMARY_ADMIN_MEMBER_ID = 'member_admin'
/** A human stage waits on the viewer when it names them, or names nobody. */
const waitsOnViewer = (assignee: OverlayTaskItem['humanAssignee']) => !assignee || assignee.memberId === PRIMARY_ADMIN_MEMBER_ID

const isMatter = (project: Pick<Project, 'kind'> | null | undefined) => project?.kind === 'matter'

/** Ancestors deeper than this are not walked (a guard against a broken parent chain). */
const MAX_DEPTH = 32
/** The latest start time still ahead on the task or an ancestor, or null (docs/task-start-time.md). */
export function startHeldUntil(task: Task | undefined, lookup: (id: string) => Task | undefined, now: number): number | null {
  let held: number | null = null
  const seen = new Set<string>()
  for (let current = task, depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (current.startAt != null && current.startAt > now) held = Math.max(held ?? 0, current.startAt)
    const parent = current.parentTaskId
    if (!parent || seen.has(parent)) break
    seen.add(parent)
    current = lookup(parent)
  }
  return held
}

const pad = (value: number) => String(value).padStart(2, '0')
/** Local `11/28 09:00`; the year leads when it is not the current one. */
export function startAtLabel(startAt: number, now: number): string {
  const date = new Date(startAt)
  const day = `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${date.getFullYear()}/${day}`
}

/**
 * The projects page's timeline, derived from the workspace snapshot: every
 * open (and loaded finished) task of a project as one pill from when it
 * arrived to when it is due, done, or projected to finish, coloured by what
 * it waits on. Pure, so the page and its tests read the same rules.
 */

export const DAY_MS = 24 * 60 * 60_000
// Far-future holds (for example year 9999) are valid schedules. Keep the
// actual dates for sorting and details, but never build a calendar to them.
const horizon = (now: number) => now + 5 * 366 * DAY_MS
export function chartTime(time: number, range: { from: number; to: number }) {
  return Math.min(range.to, Math.max(range.from, time))
}

/**
 * Priority order: a done task is done; otherwise what stops it beats what moves it.
 * `blocked` (受阻) needs someone to step in: an escalation, an error, a failed or blocked stage.
 * `waiting` (等待依賴) only waits on other tasks to finish (open `blockedBy`).
 * `scheduled` (排定): its start time, or an ancestor's, is still ahead (docs/task-start-time.md).
 */
export type TimelineStatus = keyof typeof policy.rules
/** The status filter's chips; 進行中 covers paused work, and not-started work shows only under 全部. */
export type StatusFilter = 'active' | 'scheduled' | 'waiting' | 'review' | 'user' | 'blocked' | 'done'
export type TimelineSort = 'start' | 'updated' | 'progress'

export interface TimelineTask {
  id: string
  projectId: string
  title: string
  status: TimelineStatus
  /** 0..1; a parent shows the mean of its children. */
  progress: number
  start: number
  end: number
  /** New activity the user has not opened. */
  unread: boolean
  sortOrder: number
  updatedAt: number
  children: TimelineTask[]
  /**
   * A fragment: a top-level task with no sub-tasks that is not waiting on the user
   * (needsUser or blocked). Kept off the chart, the time range, progress means
   * and the digest unless 顯示零碎任務 is on. Sub-tasks and parents never are.
   */
  minor?: boolean
  /** While `scheduled`: the start time it waits for. */
  heldUntil?: number
  /** A parent's sub-tasks, finished and in all, whatever a view filters out: the summary row's `3 / 23`. */
  tally?: { done: number; total: number }
  /** Its sub-project, or its nearest ancestor's when it has none; absent when none is set. */
  subProjectId?: string
}

export interface TimelineProject {
  project: Project
  /** Top-level tasks; sub-tasks hang under their parent. */
  tasks: TimelineTask[]
  /** Mean progress of the top-level tasks that are not minor (all of them when every one is); 0 with none. */
  progress: number
}


export function taskStatus(task: Pick<Task, 'status' | 'escalation' | 'blockedBy'>, item?: OverlayTaskItem): TimelineStatus {
  const { bits, stages } = policy
  if (task.status === 'done') return policy.states[policy.status[bits.done]] as TimelineStatus
  let flags = task.status === 'in_progress' || item?.running ? bits.running : 0
  if (task.escalation || item?.currentStage?.escalation || item?.hasError) flags |= bits.blocked
  if ((item?.blockedBy ?? task.blockedBy ?? []).some(blocker => blocker.status !== 'done' && blocker.status !== 'canceled')) flags |= bits.depends
  if (item?.askUserRequest) flags |= bits.ask
  if (item?.turn === 'human') flags |= waitsOnViewer(item.humanAssignee) ? bits.viewer : bits.other
  for (const stage of item?.currentStages ?? []) {
    if (Object.hasOwn(stages, stage.state)) flags |= stages[stage.state as keyof typeof stages]
  }
  return policy.states[policy.status[flags]] as TimelineStatus
}

export function taskProgress(task: Pick<Task, 'status'>, item?: Pick<OverlayTaskItem, 'progress'>): number {
  if (task.status === 'done') return 1
  const { done = 0, total = 0 } = item?.progress ?? {}
  return total > 0 ? Math.min(1, Math.max(0, done / total)) : 0
}

const endOfDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
}

/**
 * When the pill starts and ends: from the start time when set, else creation;
 * to completion, else the due date, else a projection from the pace so far
 * (kept between one and thirty days out), else a week from now (or from a
 * start still ahead). As long as the work took: a two-hour task is a two-hour
 * pill. (`arrivedAt` is when the task reached its current stage, so it is not
 * where the work began.)
 */
export function taskSpan(task: Pick<Task, 'status' | 'createdAt' | 'completedAt' | 'dueDate' | 'startAt'>, progress: number, now: number): { start: number; end: number } {
  const start = task.startAt ?? task.createdAt
  let end: number
  if (task.status === 'done') end = task.completedAt ?? task.createdAt
  else if (task.dueDate && endOfDay(task.dueDate) >= start) end = endOfDay(task.dueDate)
  else if (progress > 0 && start < now) end = Math.min(now + 30 * DAY_MS, Math.max(now + DAY_MS, start + (now - start) / progress))
  else end = Math.max(now, start) + 7 * DAY_MS
  return { start, end: Math.max(end, start) }
}

/** Projects with their tasks, in the projects' own order. Matters and canceled tasks stay out; a later copy of a task (a finished one loaded on demand) replaces an earlier one. */
export function buildTimeline({ projects, tasks, items, now }: { projects: Project[]; tasks: Task[]; items: OverlayTaskItem[]; now: number }): TimelineProject[] {
  const byId = new Map<string, Task>()
  for (const task of tasks) if (task.status !== 'canceled') byId.set(task.id, task)
  const itemOf = new Map<string, OverlayTaskItem>()
  for (const item of items) itemOf.set(item.id, item)
  const shaped = new Map<string, TimelineTask & { parentId: string | null }>()
  for (const task of byId.values()) {
    if (!task.projectId) continue
    const item = itemOf.get(task.id)
    const progress = taskProgress(task, item)
    const status = taskStatus(task, item)
    // A live run keeps showing as moving; anything else that waits for a start time is 排定.
    const heldUntil = status === 'active' || status === 'idle' ? (item?.running ? null : startHeldUntil(task, id => byId.get(id), now)) : null
    shaped.set(task.id, {
      ...(heldUntil != null ? { heldUntil } : {}),
      ...(typeof task.subProjectId === 'string' && task.subProjectId ? { subProjectId: task.subProjectId } : {}),
      id: task.id, projectId: task.projectId, title: task.title, status: heldUntil != null ? 'scheduled' : status, progress,
      ...taskSpan(task, progress, now), unread: Boolean(item?.needsAttention && !item.attentionSuppressed),
      sortOrder: task.sortOrder, updatedAt: task.updatedAt, children: [], parentId: task.parentTaskId ?? null
    })
  }
  const roots: Array<TimelineTask & { parentId: string | null }> = []
  for (const task of shaped.values()) {
    const parent = task.parentId ? shaped.get(task.parentId) : undefined
    if (parent && parent.projectId === task.projectId) parent.children.push(task)
    else roots.push(task)
  }
  // Inherit the parent group on descent. Aggregate each child's final span
  // on the way back, without allocating arrays or spreading wide sibling sets.
  const latest = horizon(now)
  const settle = (task: TimelineTask & { parentId?: string | null }, from?: string) => {
    if (!task.subProjectId && from) task.subProjectId = from
    const total = task.children.length
    task.minor = !task.parentId && !total && policy.rules[task.status].minor
    if (!total) return
    let done = 0, progress = 0
    for (const child of task.children) {
      settle(child, task.subProjectId)
      if (child.status === 'done') done++
      progress += child.progress
      task.start = Math.min(task.start, child.start)
      if (child.end <= latest) task.end = Math.max(task.end, child.end)
    }
    task.tally = { done, total }
    if (task.status !== 'done') task.progress = progress / total
  }
  const byProject = new Map<string, typeof roots>()
  for (const root of roots) {
    settle(root)
    const list = byProject.get(root.projectId)
    if (list) list.push(root)
    else byProject.set(root.projectId, [root])
  }
  return projects.filter(project => !isMatter(project)).map(project => {
    const own = (byProject.get(project.id) ?? []).map(strip)
    const major = own.filter(task => !task.minor)
    return { project, tasks: own, progress: mean((major.length ? major : own).map(task => task.progress)) }
  })
}

const strip = ({ parentId: _parentId, children, ...task }: TimelineTask & { parentId?: string | null }): TimelineTask => ({ ...task, children: children.map(strip) })
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0

export const FILTER_OF = policy.filters as Record<TimelineStatus, StatusFilter | null>

/** Work waiting on the user: their turn, or a form to answer. */
export const needsUser = (task: Pick<TimelineTask, 'status'>) => policy.rules[task.status].attention

export interface TimelineView {
  /** Empty means 全部. */
  statuses: ReadonlySet<StatusFilter>
  /** 僅顯示需使用者處理. */
  attention: boolean
  hideDone: boolean
  /** 顯示零碎任務: put minor tasks on the chart too. */
  showMinor?: boolean
  sort: TimelineSort
  /** Search shows named sub-tasks directly, including those usually rendered as dots. */
  query?: string
}

/** The tasks a view keeps. A parent stays when it or any child matches, and keeps only the children that match; its progress stays the mean of all of them. */
export function viewTasks(tasks: TimelineTask[], view: TimelineView): TimelineTask[] {
  const keep = (task: TimelineTask) => {
    if (view.hideDone && task.status === 'done') return false
    if (view.attention && !needsUser(task)) return false
    return !view.statuses.size || (FILTER_OF[task.status] !== null && view.statuses.has(FILTER_OF[task.status]!))
  }
  const visit = (list: TimelineTask[]): TimelineTask[] => list.flatMap(task => {
    if (task.minor && !view.showMinor) return []
    const children = visit(task.children)
    return keep(task) || children.length ? [{ ...task, children }] : []
  })
  const query = view.query?.trim().toLowerCase()
  if (query) {
    const hits = flatTasks(tasks).filter(task => keep(task) && task.title.toLowerCase().includes(query))
    return sortTasks(hits.map(task => ({ ...task, children: [], tally: undefined })), view.sort)
  }
  return sortTasks(visit(tasks), view.sort)
}

export function sortTasks(tasks: TimelineTask[], sort: TimelineSort): TimelineTask[] {
  const order = (a: TimelineTask, b: TimelineTask) =>
    sort === 'updated' ? b.updatedAt - a.updatedAt || a.sortOrder - b.sortOrder
    : sort === 'progress' ? b.progress - a.progress || a.start - b.start
    : a.start - b.start || a.sortOrder - b.sortOrder
  return [...tasks].sort(order).map(task => task.children.length ? { ...task, children: sortTasks(task.children, sort) } : task)
}

/** Preorder with one output array, even for a deeply nested search result. */
function collect(tasks: TimelineTask[], leaves: boolean): TimelineTask[] {
  const out: TimelineTask[] = []
  const visit = (list: TimelineTask[]) => {
    for (const task of list) {
      if (!leaves || !task.children.length) out.push(task)
      if (task.children.length) visit(task.children)
    }
  }
  visit(tasks)
  return out
}
export const flatTasks = (tasks: TimelineTask[]) => collect(tasks, false)
export const leafTasks = (tasks: TimelineTask[]) => collect(tasks, true)

/** Tasks (sub-tasks included) waiting on the user: the ⚠ badge's count. */
export function attentionCount(projects: TimelineProject[]): number {
  const count = (tasks: TimelineTask[]): number => tasks.reduce((sum, task) => sum + (needsUser(task) ? 1 : 0) + count(task.children), 0)
  return projects.reduce((sum, project) => sum + count(project.tasks), 0)
}

/**
 * Where a pill's label goes (docs/design/pill-spec.md §3):
 * `inside` when the bar holds it; `overflow` when it does not, so the words run
 * on past the bar's faded end over the empty track; `minimal` when the bar is
 * too short for words at all: the bar keeps only the status icon and the title
 * (no %) sits after it.
 */
export type LabelMode = 'inside' | 'overflow' | 'minimal'

/** Where an expanded parent's tree line runs: under the parent placed at `left` on `row`. */
export interface TreeParent { id: string; left: number; row: number }

export interface PlacedPill {
  task: TimelineTask
  row: number
  /** Pixel box of the bar on the chart: exactly the task's span (the status icon's width at least). */
  left: number
  width: number
  /** The expanded parent it hangs under: indented, joined by a tree line. */
  parent?: TreeParent
  label: LabelMode
  /** How far right of `left` the pill reaches, label included: what its row keeps free. */
  reach: number
  /** The label's own width; the bar's room beyond it is where the hover actions can sit. */
  need: number
  /**
   * How far the label may slide right to stay in sight while the pill starts
   * left of the view: inside, as far as it stays within the bar; running on,
   * until its icon reaches the bar's end, never into the next pill's room.
   */
  shift: number
}

/**
 * An expanded parent's last level: its sub-tasks without sub-tasks of their
 * own, one dot each in a single row, each at its start date (nudged right
 * just enough that dots on the same day never overlap).
 */
export interface PlacedDots {
  parent: TreeParent
  row: number
  /** The first dot's left edge, and how far right of it the last dot ends. */
  left: number
  reach: number
  /** Each dot's centre. */
  dots: Array<{ task: TimelineTask; at: number }>
}

/** Sizes the label estimate works in: bar height (also the narrowest bar), label font size. */
export interface PillMetrics { height: number; font: number }

/**
 * About how wide `text` sets at `px` (weight 500): CJK and full-width forms
 * one em, Latin by rough class, a little over so labels never collide.
 * Pure, so packing gives the same rows in the page and in tests.
 */
export function textWidth(text: string, px: number): number {
  let em = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x2e80 || (code >= 0xff00 && code <= 0xffef)) em += 1
    else if (char === ' ') em += 0.3
    else if (/[il.,:;|'!()[\]]/.test(char)) em += 0.32
    else if (/[mwMW%@]/.test(char)) em += 0.9
    else if (/[A-Z0-9#&]/.test(char)) em += 0.66
    else em += 0.56
  }
  return Math.ceil(em * px * 1.04)
}

/**
 * The label's layout for a bar `width` wide. A leaf: the status icon on its
 * disc (bar height − 4, 2px in), 6px, the title, then 8px and the % chip
 * while in progress, 10px end. A parent's summary: chevron 20px, bold title, the `done / total`
 * count. `minimal` below 2.5 bar heights: icon in the bar, title 6px after it.
 */
export function labelLayout(task: TimelineTask, width: number, { height, font }: PillMetrics): { label: LabelMode; reach: number; need: number } {
  if (task.children.length) {
    const tally = task.tally ?? { done: 0, total: task.children.length }
    const need = 26 + textWidth(task.title, font + 0.5) + 8 + textWidth(`${tally.done} / ${tally.total}`, font - 1) + 10
    return need <= width ? { label: 'inside', reach: width, need } : { label: 'overflow', reach: need, need }
  }
  const lead = 2 + (height - 4) + 6
  const title = textWidth(task.title, font)
  const pct = task.status === 'active' || task.status === 'paused' ? 8 + textWidth(`${Math.round(task.progress * 100)}%`, font - 1) + 10 : 0
  const need = lead + title + pct + 10
  if (need <= width) return { label: 'inside', reach: width, need }
  if (width < height * 2.5) return { label: 'minimal', reach: width + 6 + title + 4, need: width + 6 + title + 4 }
  return { label: 'overflow', reach: need, need }
}

/**
 * Packs pills into rows, first fit, in the given order. A pill keeps its row
 * clear as far as its label reaches, so an overflowing label never runs into
 * the next pill. An expanded parent takes its row, then one row of dots for
 * its sub-tasks that have none of their own, then a row per sub-task that
 * does (expanding in turn, to any depth), so its block needs that many free
 * rows together. A sub-task starts no left of its parent's indent; a bar is
 * never narrower than `minWidth` (the status icon), otherwise exactly its span.
 */
export function packRows(tasks: TimelineTask[], expanded: ReadonlySet<string>, x: (time: number) => number, { minWidth, gap, indent, dot, label }: {
  minWidth: number; gap: number; indent: number
  /** A dot's diameter; dots on one row keep their centres at least this far apart, plus 2. */
  dot: number
  /** The label's layout for a bar this wide; without it every label counts as inside. */
  label?: (task: TimelineTask, width: number) => { label: LabelMode; reach: number; need: number }
}): { pills: PlacedPill[]; dots: PlacedDots[]; rows: number } {
  const used: Array<Array<[number, number]>> = []
  type Placed = Omit<PlacedPill, 'shift'>
  // A block's rows by offset from its top; a parent is known by its offset until the block has a row.
  type Item = ({ kind: 'pill' } & Omit<Placed, 'row' | 'parent'> | { kind: 'dots' } & Omit<PlacedDots, 'row' | 'parent'>) & { parent?: { id: string; left: number; offset: number } }
  const free = (row: number, from: number, to: number) => !(used[row] ?? []).some(([a, b]) => from < b + gap && a < to + gap)
  const placed: Placed[] = [], dotRows: PlacedDots[] = []
  const box = (task: TimelineTask, left: number): Omit<Placed, 'row' | 'parent'> => {
    const width = Math.max(minWidth, x(task.end) - left)
    return { task, left, width, ...(label?.(task, width) ?? { label: 'inside' as const, reach: width, need: width }) }
  }
  const block = (task: TimelineTask, left: number, items: Item[], parent?: Item['parent']) => {
    const offset = items.length
    items.push({ kind: 'pill', ...box(task, left), parent })
    if (!expanded.has(task.id) || !task.children.length) return
    const self = { id: task.id, left, offset }
    const leaves = task.children.filter(child => !child.children.length)
    if (leaves.length) {
      const dots: PlacedDots['dots'] = []
      for (const leaf of [...leaves].sort((a, b) => a.start - b.start)) {
        const at = Math.max(x(leaf.start), left + indent, (dots[dots.length - 1]?.at ?? -Infinity) + dot + 2)
        dots.push({ task: leaf, at })
      }
      const from = dots[0].at - dot / 2
      items.push({ kind: 'dots', left: from, reach: dots[dots.length - 1].at + dot / 2 - from, dots, parent: self })
    }
    for (const child of task.children) if (child.children.length) block(child, Math.max(x(child.start), left + indent), items, self)
  }
  for (const task of tasks) {
    const items: Item[] = []
    block(task, x(task.start), items)
    const from = Math.min(...items.map(item => item.left)), to = Math.max(...items.map(item => item.left + item.reach))
    let row = 0
    while (!items.every((_, offset) => free(row + offset, from, to))) row++
    items.forEach(({ kind, parent, ...item }, offset) => {
      ;(used[row + offset] ??= []).push([from, to])
      const tree = parent && { id: parent.id, left: parent.left, row: row + parent.offset }
      if (kind === 'pill') placed.push({ ...item as Omit<Placed, 'row' | 'parent'>, row: row + offset, ...(tree ? { parent: tree } : {}) })
      else dotRows.push({ ...item as Omit<PlacedDots, 'row' | 'parent'>, row: row + offset, parent: tree! })
    })
  }
  const lefts = [...placed, ...dotRows]
  const pills = placed.map(pill => {
    const next = Math.min(Infinity, ...lefts.filter(other => other.row === pill.row && other.left > pill.left).map(other => other.left))
    const room = next - gap - (pill.left + pill.reach)
    const shift = pill.label === 'inside' ? pill.width - pill.need : Math.min(pill.width - minWidth, pill.reach - pill.need + room)
    return { ...pill, shift: Math.max(0, shift) }
  })
  return { pills, dots: dotRows, rows: used.length }
}

export type TickUnit = 'day' | 'week' | 'month'
export interface Ticks {
  unit: TickUnit
  /** Grid lines and their labels. */
  ticks: Array<{ time: number; label: string }>
  /** The row above: months over days and weeks, years over months. */
  groups: Array<{ time: number; label: string }>
}

/** The scale for a day width: days from 36px a day, weeks while a week keeps 44px, months below that. */
export function timeTicks(range: { from: number; to: number }, dayPx: number): Ticks {
  // Bound iteration independently of chartRange, including direct callers.
  const until = Math.min(range.to, range.from + 8 * 366 * DAY_MS)
  const unit: TickUnit = dayPx >= 36 ? 'day' : dayPx * 7 >= 44 ? 'week' : 'month'
  const ticks: Ticks['ticks'] = [], groups: Ticks['groups'] = []
  const md = (time: number) => { const date = new Date(time); return `${date.getMonth() + 1}/${date.getDate()}` }
  if (unit === 'month') {
    // Ticks only on real month starts; the year label starts at the left edge.
    for (const date = new Date(range.from); date.getTime() < until; date.setMonth(date.getMonth() + 1, 1)) {
      const start = new Date(date.getFullYear(), date.getMonth(), 1).getTime()
      if (start >= range.from) ticks.push({ time: start, label: getLocale() === 'en' ? date.toLocaleDateString('en', { month: 'short' }) : msg`${date.getMonth() + 1}月` })
      if (date.getMonth() === 0 || !groups.length) groups.push({ time: Math.max(range.from, start), label: getLocale() === 'en' ? String(date.getFullYear()) : msg`${date.getFullYear()}年` })
    }
    return { unit, ticks, groups }
  }
  const step = unit === 'day' ? 1 : 7
  for (let date = new Date(range.from); date.getTime() < until; date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + step)) ticks.push({ time: date.getTime(), label: md(date.getTime()) })
  for (const date = new Date(range.from); date.getTime() < until; date.setMonth(date.getMonth() + 1, 1)) {
    groups.push({ time: Math.max(range.from, new Date(date.getFullYear(), date.getMonth(), 1).getTime()), label: getLocale() === 'en' ? date.toLocaleDateString('en', { month: 'short' }) : msg`${date.getMonth() + 1}月` })
  }
  return { unit, ticks, groups }
}

/** Monday 00:00 of the week holding `time`, local time. */
export function weekStart(time: number): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return date.getTime()
}

/**
 * The chart's span: every task (minor ones only with `withMinor`), two weeks
 * back and six forward from today, on whole weeks; at most a year back. When
 * zoomed out, `minDays` keeps the span at least as wide as the view, today
 * two-fifths in.
 */
export function chartRange(projects: TimelineProject[], now: number, { withMinor = true, minDays = 0 }: { withMinor?: boolean; minDays?: number } = {}): { from: number; to: number } {
  const all = projects.flatMap(project => flatTasks(project.tasks.filter(task => withMinor || !task.minor)))
  minDays = Math.min(minDays, 5 * 366)
  const earliest = Math.max(now - 365 * DAY_MS, Math.min(now - 14 * DAY_MS, now - minDays * 0.4 * DAY_MS, ...all.map(task => task.start)))
  const latest = Math.max(now + 42 * DAY_MS, now + minDays * 0.6 * DAY_MS, ...all.flatMap(task => [task.start, task.end]).filter(time => time <= horizon(now)))
  return { from: weekStart(earliest), to: weekStart(latest) + 7 * DAY_MS }
}

/*
 * Sub-project grouping (Atelier docs/sub-projects.md). The view cannot import
 * Atelier's core, so the tree rules below are ported from
 * src/shared/sub-projects.ts (subProjectForest,
 * groupBySubProject, segmentLabel); keep their behaviour identical.
 */
type SubProject = TimelineSubProjectInput

/** The label of the bucket for a project's tasks that sit on no sub-project (core's UNGROUPED_LABEL). */
export const UNGROUPED_LABEL = '未分組'

const bySubProjectSort = (a: SubProject, b: SubProject) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt || a.id.localeCompare(b.id)

/** What a node shows: its prefix, else its name (core's segmentLabel). */
export const subProjectName = (node: Pick<SubProject, 'name' | 'prefix'>) => node.prefix?.trim() || node.name

interface SubProjectTreeNode { node: SubProject; depth: number; children: SubProjectTreeNode[] }

/** One project's nodes as a sorted forest; nodes whose parent is missing sit at the top (core's subProjectForest). */
function subProjectForest(list: readonly SubProject[], projectId: string): SubProjectTreeNode[] {
  const own = list.filter(node => node.projectId === projectId)
  const ids = new Set(own.map(node => node.id))
  const children = new Map<string | null, SubProject[]>()
  for (const node of own) {
    const parent = node.parentId && ids.has(node.parentId) && node.parentId !== node.id ? node.parentId : null
    const siblings = children.get(parent)
    if (siblings) siblings.push(node)
    else children.set(parent, [node])
  }
  const seen = new Set<string>()
  const build = (parent: string | null, depth: number): SubProjectTreeNode[] =>
    (children.get(parent) ?? []).sort(bySubProjectSort).flatMap(node => {
      if (seen.has(node.id)) return []
      seen.add(node.id)
      return [{ node, depth, children: build(node.id, depth + 1) }]
    })
  const forest = build(null, 0)
  // A cycle in stored data leaves nodes unreached: show them at the top rather than lose them.
  for (const node of own.filter(node => !seen.has(node.id)).sort(bySubProjectSort)) {
    if (seen.has(node.id)) continue
    seen.add(node.id)
    forest.push({ node, depth: 0, children: build(node.id, 1) })
  }
  return forest
}


export interface SubProjectGroup<T> {
  /** null: the project's own tasks (未分組). */
  node: SubProject | null
  depth: number
  /** Tasks directly on this node. */
  tasks: T[]
  children: SubProjectGroup<T>[]
  /** Tasks on this node and every descendant. */
  total: number
}

/**
 * One project's tasks by node, in tree order (core's groupBySubProject). Tasks
 * on an unknown node fall into 未分組, which comes last and is left out when
 * empty, as are nodes with no tasks.
 */
export function groupBySubProject<T extends { subProjectId?: string | null }>(tasks: readonly T[], list: readonly SubProject[], projectId: string): SubProjectGroup<T>[] {
  const forest = subProjectForest(list, projectId)
  const known = new Set<string>()
  for (const node of list) if (node.projectId === projectId) known.add(node.id)
  const direct = new Map<string | null, T[]>()
  for (const task of tasks) {
    const key = task.subProjectId && known.has(task.subProjectId) ? task.subProjectId : null
    const bucket = direct.get(key)
    if (bucket) bucket.push(task)
    else direct.set(key, [task])
  }
  const build = (entries: readonly SubProjectTreeNode[]): SubProjectGroup<T>[] => entries.flatMap(entry => {
    const children = build(entry.children)
    const own = direct.get(entry.node.id) ?? []
    const total = own.length + children.reduce((sum, child) => sum + child.total, 0)
    return total ? [{ node: entry.node, depth: entry.depth, tasks: own, children, total }] : []
  })
  const groups = build(forest)
  const loose = direct.get(null) ?? []
  if (loose.length) groups.push({ node: null, depth: 0, tasks: loose, children: [], total: loose.length })
  return groups
}

/** Whether the project has any sub-project: only then does the timeline group it. */
export const hasSubProjects = (list: readonly SubProject[], projectId: string) => list.some(node => node.projectId === projectId)

/** A group's key for fold state: the node's id, or the project's 未分組. */
export const groupKey = (node: SubProject | null, projectId: string) => node ? node.id : `ungrouped:${projectId}`

/** Every group key of a project's shown tasks, in tree order. */
export function groupKeys(tasks: readonly TimelineTask[], list: readonly SubProject[], projectId: string): string[] {
  const walk = (groups: SubProjectGroup<TimelineTask>[]): string[] => groups.flatMap(group => [groupKey(group.node, projectId), ...walk(group.children)])
  if (!hasSubProjects(list, projectId)) return []
  const groups = groupBySubProject(tasks, list, projectId)
  // As groupLanes: a project whose shown tasks sit on no node is not grouped.
  return groups.some(group => group.node) ? walk(groups) : []
}

/** The summary bar's segments, left to right: finished work first, what stops it last. */
export type MixStatus = Exclude<TimelineStatus, 'paused' | 'user'>
export const MIX_ORDER = policy.mix as readonly MixStatus[]

/**
 * Where a grouped project's rows sit, counted from the block's head: header
 * rows above (`groups`) and pill rows above (`rows`). The page turns these
 * into lengths with its density's CSS sizes.
 */
export interface LaneAt { groups: number; rows: number }

export type GroupLane<P> =
  /** A group's header row: its name in the column; on the chart its span, or its summary bar while folded. */
  | {
      kind: 'group'; key: string; name: string; depth: number; folded: boolean; at: LaneAt
      /** Its subtree's last-level tasks, finished included: the count. */
      count: number; done: number; blocked: number
      /** Last-level tasks per status, in MIX_ORDER, none left out but zeros. */
      mix: Array<{ status: MixStatus; count: number }>
      start: number; end: number
    }
  /** A group's own tasks, packed; `done` when they are the finished ones its chip opened. */
  | { kind: 'rows'; key: string; done: boolean; at: LaneAt; packed: P }
  /** The ✓ 已完成 N chip that holds a group's finished tasks, one row; `count` is their last-level tasks, as the header counts. */
  | { kind: 'done'; key: string; count: number; open: boolean; start: number; end: number; at: LaneAt }

/** Finished with nothing left open under it: what a group's ✓ 已完成 chip may hold. A done parent with open sub-tasks shown stays out. */
export function finishedTask(task: TimelineTask): boolean {
  return task.status === 'done' && task.children.every(finishedTask)
}

/** A project's nodes whose name or prefix holds `query`, with every node under them: a search for a group shows its tasks. */
export function matchingSubProjects(list: readonly SubProject[], projectId: string, query: string): Set<string> {
  const needle = query.trim().toLowerCase()
  const own = list.filter(node => node.projectId === projectId)
  const out = new Set(needle ? own.filter(node => node.name.toLowerCase().includes(needle) || !!node.prefix?.toLowerCase().includes(needle)).map(node => node.id) : [])
  for (let grew = out.size > 0; grew;) {
    grew = false
    for (const node of own) if (node.parentId && out.has(node.parentId) && !out.has(node.id)) { out.add(node.id); grew = true }
  }
  return out
}

/**
 * A grouped project's rows, top to bottom: per group in tree order its header,
 * then (unless folded) its open tasks packed, its finished ones behind one chip
 * (packed under it while open; with `foldDone` off they pack with the rest),
 * then its child groups. A folded group hides its subtree behind its summary.
 */
export function groupLanes<P extends { rows: number }>(tasks: readonly TimelineTask[], list: readonly SubProject[], projectId: string, { folded, doneOpen, foldDone, pack }: {
  folded: (key: string) => boolean
  doneOpen: (key: string) => boolean
  foldDone: boolean
  pack: (tasks: TimelineTask[]) => P
}): { lanes: Array<GroupLane<P>>; groups: number; rows: number } {
  const lanes: Array<GroupLane<P>> = []
  let groups = 0, rows = 0
  // Postorder summaries are shared by every ancestor. Only the visible
  // groups run the caller's folding and packing callbacks, in display order.
  const summaries = new Map<SubProjectGroup<TimelineTask>, ReturnType<typeof summarize>>()
  function summarize(tasks: readonly TimelineTask[]) {
    let start = Infinity, end = -Infinity, count = 0
    const counts = new Array<number>(MIX_ORDER.length).fill(0)
    const scan = (task: TimelineTask) => {
      start = Math.min(start, task.start)
      end = Math.max(end, task.end)
      if (task.children.length) task.children.forEach(scan)
      else { count++; counts[policy.rules[task.status].group]++ }
    }
    tasks.forEach(scan)
    return { start, end, count, counts }
  }
  const measure = (group: SubProjectGroup<TimelineTask>) => {
    const total = summarize(group.tasks)
    for (const child of group.children) {
      measure(child)
      const part = summaries.get(child)!
      total.start = Math.min(total.start, part.start)
      total.end = Math.max(total.end, part.end)
      total.count += part.count
      for (let i = 0; i < total.counts.length; i++) total.counts[i] += part.counts[i]
    }
    summaries.set(group, total)
  }
  const visit = (group: SubProjectGroup<TimelineTask>) => {
    const key = groupKey(group.node, projectId)
    const { counts, count, start, end } = summaries.get(group)!
    const isFolded = folded(key)
    lanes.push({
      kind: 'group', key, name: group.node ? subProjectName(group.node) : uiText(UNGROUPED_LABEL), depth: group.depth, folded: isFolded, at: { groups, rows },
      count, done: counts[policy.rules.done.group], blocked: counts[policy.rules.blocked.group],
      mix: MIX_ORDER.flatMap((status, index) => counts[index] ? [{ status, count: counts[index] }] : []),
      start, end
    })
    groups++
    if (isFolded) return
    const open: TimelineTask[] = foldDone ? [] : group.tasks
    const finished: TimelineTask[] = []
    if (foldDone) for (const task of group.tasks) (finishedTask(task) ? finished : open).push(task)
    if (open.length) {
      const packed = pack(open)
      lanes.push({ kind: 'rows', key, done: false, at: { groups, rows }, packed })
      rows += packed.rows
    }
    if (finished.length) {
      const isOpen = doneOpen(key), span = summarize(finished)
      lanes.push({ kind: 'done', key, count: span.count, open: isOpen, start: span.start, end: span.end, at: { groups, rows } })
      rows++
      if (isOpen) {
        const packed = pack(finished)
        lanes.push({ kind: 'rows', key, done: true, at: { groups, rows }, packed })
        rows += packed.rows
      }
    }
    group.children.forEach(visit)
  }
  const found = groupBySubProject(tasks, list, projectId)
  // Nothing shown sits on a node: no lone 未分組 header, the project draws as it would without sub-projects.
  if (found.every(group => !group.node)) return { lanes: [], groups: 0, rows: 0 }
  found.forEach(measure)
  found.forEach(visit)
  return { lanes, groups, rows }
}
