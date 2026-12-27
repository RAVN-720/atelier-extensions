import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import { rules } from './status.json'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Checkbox, Input, Button } from '../../../view-ui/Controls'
import { Drawer, Popover, Tooltip } from '../../../view-ui/Overlay'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { EmptyState, List as ViewList, ListItem, PageHeader } from '../../../view-ui/Layout'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import {
  ArrowDownUp, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsLeft, ChevronsRight, ChevronsUpDown, Circle, CircleCheckBig, Diamond, Ellipsis, ExternalLink, Eye, EyeOff, Layers,
  List, ListFilter, ListTree, Lock, MessageSquare, Pause, Play, Search, TriangleAlert, UserRound, X
} from 'lucide-react'
import {
  DAY_MS, attentionCount, buildTimeline, chartRange, chartTime, groupKeys, groupLanes, hasSubProjects, matchingSubProjects, packRows, sortTasks, flatTasks, labelLayout, leafTasks, showsPercent, startAtLabel, textWidth, timeTicks, viewTasks,
  type GroupLane, type LaneAt, type PillMetrics, type TimelineSubProjectInput, type PlacedDots, type PlacedPill, type StatusFilter, type TreeParent, type TimelineItemInput, type TimelineProject, type TimelineProjectInput, type TimelineSort, type TimelineStatus,
  type TimelineTask, type TimelineTaskInput
} from './project-timeline'
import { parseIds, validId, type ViewBridge, type ViewState } from './bridge'

/** Day width at 100%; the zoom menu, ⌘/ctrl+wheel, wheel over the scale, pinch and +/- scale it from a season to a week and a half per screen. */
const DAY_PX = 16
const ZOOM_MIN = 0.125, ZOOM_MAX = 6
const ZOOMS = [0.25, 0.5, 1, 2, 4] as const
/**
 * Below this zoom (6.4px a day: a 1000px chart holds about five months) sub-project
 * groups render as summary bars, whatever their stored fold, until the zoom comes
 * back. The 50% preset and fitting a quarter's work stay above it.
 */
export const FAR_ZOOM = 0.4
/**
 * Pill bar height and label size per row density (pill-spec.md §6). A bar
 * is exactly its task's span, never narrower than its height (the status
 * icon); the label runs on past a short bar. A sub-task starts at least
 * CHILD_INDENT right of its parent, past the tree line under the chevron.
 * The last level is a row of DOT-wide status dots (--dot in the CSS).
 */
const PILL: Record<'comfortable' | 'compact', PillMetrics> = { comfortable: { height: 24, font: 13 }, compact: { height: 22, font: 12 } }
const CHILD_INDENT = 28, TREE_X = 12, DOT = 12
/** Gap kept between two pills (labels included) in one row; the width the hover actions (↗ …) take. */
const PILL_GAP = 10, ACTIONS_W = 46
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 1000) / 1000))
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * The project column (docs/design/2026-11-25-projects-canvas-layout.md §2):
 * its width picks the density. 200–280 expanded, 128–199 compact, 52 collapsed;
 * a drag or a key step that lands between 52 and 128 snaps to one of them.
 */
const COL_MIN = 52, COL_COMPACT = 128, COL_EXPANDED = 200, COL_MAX = 280, COL_STEP = 8
type ColumnMode = 'expanded' | 'compact' | 'collapsed'
const columnMode = (width: number): ColumnMode => width >= COL_EXPANDED ? 'expanded' : width >= COL_COMPACT ? 'compact' : 'collapsed'
const snapColumn = (width: number) => width < 90 ? COL_MIN : clamp(Math.round(width), COL_COMPACT, COL_MAX)
const stepColumn = (width: number, direction: 1 | -1) => direction > 0
  ? width < COL_COMPACT ? COL_COMPACT : Math.min(COL_MAX, width + COL_STEP)
  : width - COL_STEP < COL_COMPACT ? COL_MIN : width - COL_STEP
/** The right panel: 320 … min(640, half the page), docked beside the chart while the chart keeps 560. */
const PANEL_MIN = 320, PANEL_MAX = 640, PANEL_DEFAULT = 360, PANEL_STEP = 8, PANEL_GAP = 12
const DOCK_PAGE_MIN = 1280, DOCK_CHART_MIN = 560
/** Below this much chart the column renders collapsed whatever width was chosen. */
const CHART_WITH_COLUMN_MIN = 480

type Density = 'comfortable' | 'compact'
type SidePanel = 'list' | 'agent'
/** Defaults by the page's own width; 0 (not measured yet) takes the widest. Comfortable rows at every width; 緊湊 only when chosen. */
function pageDefaults(width: number): { column: number; density: Density } {
  if (width === 0 || width >= 1600) return { column: 224, density: 'comfortable' }
  if (width >= 1280) return { column: 152, density: 'comfortable' }
  return { column: COL_MIN, density: 'comfortable' }
}

/**
 * What the user chose here last time; a stored column width or density wins
 * over the page-width default. Kept in the view's device state (this device
 * only, shared by its windows); the host copies the former local key
 * `atelier.projects.layout.v1` into it on first read, same shape.
 */
interface LayoutPrefs {
  columnWidth?: number
  /** The width « folded away from, for ». */
  columnRestore?: number
  panelWidth?: number
  density?: Density
  /** 'none': closed on purpose; absent: the page-width default. */
  panel?: SidePanel | 'none'
  hidden?: string[]
  /** 依子專案分組; absent: on whenever a shown project has sub-projects. */
  grouping?: boolean
}
/** Hidden project ids kept: enough for any workspace, small enough for the 16 KB device state. */
const HIDDEN_MAX = 100
export function normalizeLayout(value: unknown): LayoutPrefs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const stored = value as Record<string, unknown>
  const num = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry) ? entry : undefined
  return {
    columnWidth: num(stored.columnWidth), columnRestore: num(stored.columnRestore), panelWidth: num(stored.panelWidth),
    density: stored.density === 'compact' || stored.density === 'comfortable' ? stored.density : undefined,
    panel: stored.panel === 'list' || stored.panel === 'agent' || stored.panel === 'none' ? stored.panel : undefined,
    hidden: Array.isArray(stored.hidden) ? stored.hidden.filter((id): id is string => typeof id === 'string' && id.length <= 120).slice(0, HIDDEN_MAX) : undefined,
    grouping: typeof stored.grouping === 'boolean' ? stored.grouping : undefined
  }
}

/** The layout from device state; `update` applies a user's change and stores it (a write that fails leaves it unremembered). */
function useLayoutPrefs(host: ViewBridge): [LayoutPrefs, (change: (current: LayoutPrefs) => LayoutPrefs) => void] {
  const [prefs, setPrefs] = useState<LayoutPrefs>({})
  const latest = useRef(prefs)
  useEffect(() => host.onDeviceState(value => {
    // Undefined: not delivered yet or nothing stored; the defaults stand.
    if (value === undefined) return
    latest.current = normalizeLayout(value)
    setPrefs(latest.current)
  }), [host])
  const update = useCallback((change: (current: LayoutPrefs) => LayoutPrefs) => {
    const next = normalizeLayout(change(latest.current))
    latest.current = next
    setPrefs(next)
    Promise.resolve().then(() => host.setDeviceState(next)).catch(() => undefined)
  }, [host])
  return [prefs, update]
}

const STATUS_LABEL: Record<TimelineStatus, string> = { get done() { return uiText('已完成') }, get blocked() { return uiText('受阻') }, get waiting() { return uiText('等待依賴') }, get review() { return uiText('待審核') }, get user() { return uiText('使用者處理') }, get paused() { return uiText('暫停') }, get scheduled() { return uiText('排定') }, get active() { return uiText('進行中') }, get idle() { return uiText('尚未開始') } }
const FILTERS: Array<{ key: StatusFilter | 'all'; label: string }> = [
  { key: 'all', get label() { return uiText('全部') } }, { key: 'active', get label() { return uiText('進行中') } }, { key: 'scheduled', get label() { return uiText('排定') } }, { key: 'waiting', get label() { return uiText('等待依賴') } },
  { key: 'review', get label() { return uiText('待審核') } }, { key: 'user', get label() { return uiText('使用者處理') } }, { key: 'blocked', get label() { return uiText('受阻') } }, { key: 'done', get label() { return uiText('已完成') } }
]
const SORTS: Array<{ key: TimelineSort; label: string }> = [{ key: 'start', get label() { return uiText('開始時間') } }, { key: 'updated', get label() { return uiText('最近更新') } }, { key: 'progress', get label() { return uiText('進度') } }]
type Menu = 'projects' | 'status' | 'sort' | 'more' | 'zoom'

/** One plain glyph per status (pill-spec.md §2), drawn in the status's text colour. */
export function StatusGlyph({ status, size = 14 }: { status: TimelineStatus | 'all'; size?: number }) {
  const props = { size, 'aria-hidden': true as const, strokeWidth: 2.2 }
  switch (status) {
    case 'all': return <Layers {...props}/>
    case 'done': return <Check {...props} strokeWidth={2.8}/>
    case 'blocked': return <Diamond {...props}/>
    case 'waiting': return <Lock {...props} fill="currentColor" fillOpacity={0.9}/>
    case 'review': return <Eye {...props}/>
    case 'user': return <UserRound {...props}/>
    case 'paused': return <Pause {...props}/>
    case 'idle': return <Circle {...props}/>
    case 'scheduled': return <CalendarDays {...props}/>
    default: return <Play {...props} strokeLinejoin="round"/>
  }
}

const percent = (value: number) => `${Math.round(value * 100)}%`
const monthDay = (time: number, now: number) => { const date = new Date(time); return `${date.getFullYear() === new Date(now).getFullYear() ? '' : date.getFullYear() + '/'}${date.getMonth() + 1}/${date.getDate()}` }
/** Keyboard focus shows the task card at once; a click's focus does not. */
const focusVisible = (element: Element) => { try { return element.matches(':focus-visible') } catch { return true } }
export const TASK_CARD_ID = 'projects-task-card'
/** Hovering (after a rest: 600ms on the chart, where the hover actions come first; 300ms in the list) or keyboard-focusing a pill or a list row shows its card; null hides it. */
type TaskTip = (task: TimelineTask | null, element?: HTMLElement | null, now?: boolean) => void

/** What `projectTimeline.read` returns: the board's projects, tasks and work items, trimmed to what the timeline reads. */
export interface TimelineData {
  projects: TimelineProjectInput[]
  tasks: TimelineTaskInput[]
  items: TimelineItemInput[]
  /** Items waiting on the user per project, deleted tasks left out. */
  pending: Record<string, number>
  /** The finished history, present when asked for. */
  completed?: TimelineTaskInput[]
  completedRevision: string
  sampledAt: number
  /** Every project's sub-project nodes; absent on hosts before sub-projects, and the page then groups nothing. */
  subProjects?: TimelineSubProjectInput[]
}

/** The nodes the read sent that a tree can use; anything malformed is left out. */
function subProjectsOf(value: unknown): TimelineSubProjectInput[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return []
    const node = entry as Record<string, unknown>
    if (typeof node.id !== 'string' || !node.id || typeof node.projectId !== 'string' || typeof node.name !== 'string') return []
    return [{
      id: node.id, projectId: node.projectId, parentId: typeof node.parentId === 'string' ? node.parentId : null, name: node.name,
      prefix: typeof node.prefix === 'string' ? node.prefix : null,
      sortOrder: typeof node.sortOrder === 'number' && Number.isFinite(node.sortOrder) ? node.sortOrder : 0,
      createdAt: typeof node.createdAt === 'number' && Number.isFinite(node.createdAt) ? node.createdAt : 0
    }]
  })
}

function timelineData(value: unknown): TimelineData | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Partial<TimelineData>
  if (!Array.isArray(data.projects) || !Array.isArray(data.tasks) || !Array.isArray(data.items) || typeof data.sampledAt !== 'number') return null
  return {
    projects: data.projects, tasks: data.tasks, items: data.items,
    pending: data.pending && typeof data.pending === 'object' ? data.pending : {},
    completed: Array.isArray(data.completed) ? data.completed : undefined,
    completedRevision: typeof data.completedRevision === 'string' ? data.completedRevision : '',
    sampledAt: data.sampledAt,
    subProjects: subProjectsOf(data.subProjects)
  }
}

/**
 * The board, read again on each host revision (a new snapshot) or a change in
 * the deleted ids; the finished history rides along only when the host's
 * `completedRevision` moved past the last one loaded. The last good read stays
 * on screen while a new one loads, the newest request wins, and a failed read
 * is retried on the next revision.
 */
function useTimelineData(host: ViewBridge, state: ViewState): { data: TimelineData | null; completed: TimelineTaskInput[]; failed: boolean; isSettled: () => boolean } {
  const [data, setData] = useState<TimelineData | null>(null)
  const [completed, setCompleted] = useState<TimelineTaskInput[]>([])
  const [failed, setFailed] = useState(false)
  const track = useRef<{ key?: string; loaded?: string; serial: number; settled?: boolean }>({ serial: 0 })
  const deleted = state.params.deleted ?? ''
  const completedRevision = state.params.completedRevision ?? ''
  const key = `${state.revision ?? ''}\n${deleted}\n${completedRevision}`
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  useEffect(() => {
    if (!state.active || data) return
    let disposed = false
    void readConfirmed<TimelineData>(['projectTimeline.read', deleted]).then(value => {
      const saved = timelineData(value)
      if (disposed || track.current.settled || !saved) return
      setData(saved)
      setCompleted(saved.completed ?? [])
    })
    return () => { disposed = true }
  }, [state.active, data, deleted])
  useEffect(() => {
    const current = track.current
    // Calls are refused while the view is inactive; the same key is tried again once it is active.
    if (!state.active || current.key === key) return
    current.key = key
    current.settled = false
    const serial = ++current.serial
    const withCompleted = current.loaded !== completedRevision
    const input: { completed?: true; deleted: string[] } = { deleted: parseIds(deleted) }
    if (withCompleted) input.completed = true
    trackRead(host.call('projectTimeline.read', input), 'projectTimeline.read').then(result => {
      if (serial !== current.serial) return
      const next = timelineData(result)
      if (!next) { current.key = undefined; setFailed(true); return }
      if (withCompleted && next.completed) { current.loaded = completedRevision; setCompleted(next.completed) }
      saveConfirmed(['projectTimeline.read', deleted], { ...next, completed: next.completed ?? completed })
      current.settled = true
      setData(next); setLoadedKey(key); setFailed(false)
    }, () => { if (serial === current.serial) { current.key = undefined; setFailed(true) } })
    return () => { current.serial++; current.key = undefined; current.settled = false }
  }, [host, state.active, key, deleted, completedRevision])
  const isSettled = useCallback(() => loadedKey === key && !failed && track.current.settled === true, [loadedKey, key, failed])
  return { data, completed, failed, isSettled }
}

/** A project's mark: its favicon when the board sent one as a data URL, else its initial. */
function ProjectIcon({ project, size }: { project: TimelineProjectInput; size: number }) {
  const favicon = typeof project.faviconUrl === 'string' && project.faviconUrl.startsWith('data:image/') ? project.faviconUrl : null
  if (favicon) return <img className="projects-avatar-img" src={favicon} alt="" width={size} height={size} draggable={false}/>
  return <span className="projects-avatar-initial" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.5)) }}>
    {Array.from(project.name.trim())[0]?.toUpperCase() ?? '·'}
  </span>
}

/** The pending count in a logo's corner. */
function CornerCount({ count }: { count: number }) {
  return <em className="projects-count" aria-hidden="true">{count > 9 ? '9+' : count}</em>
}

/** Width of the element itself, not the window: the panel is resizable. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => { const measured = entries[0]?.contentRect.width; if (measured !== undefined) setWidth(measured) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

function ProjectPopover({ className, ...props }: ComponentProps<typeof Popover>) {
  return <Popover {...props} className={`atelier-popover projects-popover${className ? ` ${className}` : ''}`} onContextMenu={event => event.preventDefault()}/>
}

function MenuItem({ checked, onSelect, children, kind = 'radio', disabled }: { checked: boolean; onSelect: () => void; children: ReactNode; kind?: 'radio' | 'checkbox' | 'plain'; disabled?: boolean }) {
  return <Pressable type="button" role={kind === 'plain' ? 'menuitem' : kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'} aria-checked={kind === 'plain' ? undefined : checked} tabIndex={-1} className="projects-menu-item" disabled={disabled} onClick={onSelect}>
    <span>{children}</span>{kind !== 'plain' && <span className="projects-menu-check">{checked && <Check size={15} strokeWidth={2.4} aria-hidden="true"/>}</span>}
  </Pressable>
}

function ProgressRing({ value, size = 22 }: { value: number; size?: number }) {
  const r = size / 2 - 2.5, c = 2 * Math.PI * r
  return <svg className="projects-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
    <circle cx={size / 2} cy={size / 2} r={r} className="projects-ring-track"/>
    <circle cx={size / 2} cy={size / 2} r={r} className="projects-ring-value" strokeDasharray={`${c * value} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`}/>
  </svg>
}

/**
 * A vertical resize handle: invisible until hover or focus, drag to resize,
 * arrow keys step, double-click returns to the default. `onDrag` gets the
 * width at the press and the pointer's travel since (right is positive).
 */
function Separator({ className, label, value, min, max, onDrag, onStep, onReset }: {
  className: string; label: string; value: number; min: number; max: number
  onDrag: (start: number, dx: number) => void; onStep: (direction: 1 | -1) => void; onReset: () => void
}) {
  const press = useRef<{ x: number; value: number; id: number } | null>(null)
  const end = (event: React.PointerEvent<HTMLDivElement>) => {
    if (press.current?.id !== event.pointerId) return
    press.current = null
    delete event.currentTarget.dataset.dragging
  }
  return <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={min} aria-valuemax={max} tabIndex={0} className={`projects-separator ${className}`}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault()
      press.current = { x: event.clientX, value, id: event.pointerId }
      event.currentTarget.setPointerCapture?.(event.pointerId)
      event.currentTarget.dataset.dragging = 'true'
    }}
    onPointerMove={event => { const held = press.current; if (held && held.id === event.pointerId) onDrag(held.value, event.clientX - held.x) }}
    onPointerUp={end} onPointerCancel={end} onDoubleClick={onReset}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault(); onStep(event.key === 'ArrowRight' ? 1 : -1)
    }}/>
}

/** Work moving now shows how far it has come. */

/**
 * One task on the chart (pill-spec.md), in four layers: the duration bar
 * (exactly the task's span, its tint, the progress fill, a faded end), the
 * label (status icon, title, % while in progress; inside the bar, running on
 * past it, or after a minimal bar), the status marks (unread), and the
 * interaction layer (hover border with ↗ and …, the selected frame). A parent
 * is a summary row instead: chevron, bold title, `done / total`, a thin
 * progress line, no coloured bar.
 */
function Pill({ pill, expanded, open, described, onToggle, onOpen, onOpenFull, onMenu, onTip }: {
  pill: PlacedPill; expanded: boolean; open: boolean
  /** Its card is showing. */
  described: boolean
  onToggle?: () => void; onOpen: () => void; onOpenFull: () => void; onMenu: (element: HTMLElement) => void; onTip: TaskTip
}) {
  useUiLocale()
  const { task, label } = pill
  const parent = task.children.length > 0
  const tally = task.tally ?? { done: task.children.filter(child => child.status === 'done').length, total: task.children.length }
  const fill = parent ? 0 : task.status === 'done' ? 1 : showsPercent(task) ? task.progress : 0
  const name = `${task.title}${parent ? msg`（含 ${task.children.length} 項子任務）` : ''}`
  // ↗ and … sit at the bar's end while the bar has room past its label, else right after the label.
  const actions = pill.width - pill.need >= ACTIONS_W ? 'end' : 'after'
  return <div className="projects-pill" data-status={task.status} data-kind={parent ? 'summary' : 'task'} data-label={label} data-actions={actions} data-open={open || undefined} data-child={pill.parent ? true : undefined}
    style={{ '--fill': percent(fill), '--progress': percent(task.progress) } as CSSProperties}
    onPointerEnter={event => onTip(task, event.currentTarget)} onPointerLeave={() => onTip(null)} onPointerDown={() => onTip(null)}>
    <span className="projects-pill-bar" aria-hidden="true">{fill > 0 && <span className="projects-pill-fill"/>}</span>
    {parent && onToggle && <Pressable type="button" className="projects-pill-toggle" data-slide aria-expanded={expanded} aria-label={msg`${expanded ? uiText('收合') : uiText('展開')}「${task.title}」的子任務`} onClick={onToggle}>
      {expanded ? <ChevronDown size={15} strokeWidth={2.4} aria-hidden="true"/> : <ChevronRight size={15} strokeWidth={2.4} aria-hidden="true"/>}
    </Pressable>}
    <Pressable type="button" className="projects-pill-main" aria-describedby={described ? TASK_CARD_ID : undefined}
      aria-label={`${name}，${STATUS_LABEL[task.status]}，${percent(task.progress)}`} aria-current={open || undefined} onClick={onOpen}
      onFocus={event => { if (focusVisible(event.currentTarget)) onTip(task, event.currentTarget.parentElement, true) }} onBlur={() => onTip(null)}>
      {parent
        ? <span className="projects-pill-label"><span className="projects-pill-title" data-slide>{task.title}</span><span className="projects-pill-count" data-slide>{tally.done} / {tally.total}</span></span>
        : <span className="projects-pill-label">
            <span className="projects-pill-glyph" data-slide><StatusGlyph status={task.status} size={13}/></span>
            <span className="projects-pill-title" data-slide>{task.title}</span>
            {/* Inside the bar the % keeps its place at the bar's end; past the bar it follows the title. */}
            {label !== 'minimal' && showsPercent(task) && <span className="projects-pill-pct" data-slide={label !== 'inside' || undefined}>{percent(task.progress)}</span>}
          </span>}
    </Pressable>
    {parent && <span className="projects-pill-line" aria-hidden="true"><span/></span>}
    {task.unread && <span className="projects-pill-dot" role="img" aria-label={uiText("有新進度")}/>}
    <span className="projects-pill-actions">
      <Pressable type="button" className="projects-pill-action" aria-label={msg`在完整頁面開啟「${task.title}」`} title={uiText("在完整頁面開啟")} onClick={onOpenFull}><ExternalLink size={12} strokeWidth={2.2} aria-hidden="true"/></Pressable>
      <Pressable type="button" className="projects-pill-action" aria-haspopup="menu" aria-label={msg`「${task.title}」的更多操作`} title={uiText("更多")} onClick={event => onMenu(event.currentTarget)}><Ellipsis size={13} strokeWidth={2.4} aria-hidden="true"/></Pressable>
    </span>
  </div>
}

/** What the column and its tooltip card say about a project beyond its name. */
interface ProjectStats { pending: number; blocked: number; unread: number }

/** Handlers the project column hands each logo and name. */
interface LabelHandlers {
  onFold: (id: string) => void
  onFocusProject: (id: string) => void
  /** Right-click (with the pointer's place) or Shift+F10 / the menu key (at the element). */
  onContext: (id: string, element: HTMLElement, point?: { x: number; y: number }) => void
  /** Collapsed column: hovering or focusing a logo shows its card, null hides it. */
  onTip: (id: string | null, element?: HTMLElement) => void
}

const contextKeys = (open: (element: HTMLElement) => void) => (event: React.KeyboardEvent<HTMLElement>) => {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); open(event.currentTarget) }
}

function ProjectLabel({ entry, shownCount, folded, mode, focused, stats, tipId, handlers, children }: {
  entry: TimelineProject; shownCount: number; folded: boolean; mode: ColumnMode; focused: boolean; stats: ProjectStats
  tipId: string | null; handlers: LabelHandlers
  /** A grouped project's group rows, placed down the column beside their lanes. */
  children?: ReactNode
}) {
  useUiLocale()
  const { project, progress } = entry
  const canFold = shownCount > 0
  const pending = stats.pending
  const icon = <span className="projects-avatar"><ProjectIcon project={project} size={mode === 'expanded' ? 32 : 24}/></span>
  const context = (event: React.MouseEvent<HTMLElement>) => { event.preventDefault(); handlers.onContext(project.id, event.currentTarget, { x: event.clientX, y: event.clientY }) }
  const keys = contextKeys(element => handlers.onContext(project.id, element))
  const tip = mode === 'collapsed' ? {
    onPointerEnter: (event: React.PointerEvent<HTMLElement>) => handlers.onTip(project.id, event.currentTarget),
    onPointerLeave: () => handlers.onTip(null),
    onFocus: (event: React.FocusEvent<HTMLElement>) => handlers.onTip(project.id, event.currentTarget),
    onBlur: () => handlers.onTip(null),
    'aria-describedby': tipId === project.id ? 'projects-tip' : undefined
  } : {}
  const count = pending > 0 ? msg`，${pending} 項待處理` : ''
  return <div className="projects-block-label">
    {canFold
      ? <Pressable type="button" className="projects-logo" aria-expanded={!folded} aria-label={`${folded ? uiText('展開') : uiText('收合')}「${project.name}」${count}`}
          onClick={() => handlers.onFold(project.id)} onContextMenu={context} onKeyDown={keys} {...tip}>
          {icon}<span className="projects-logo-fold" aria-hidden="true">{folded ? <ChevronRight size={16} strokeWidth={2.4}/> : <ChevronDown size={16} strokeWidth={2.4}/>}</span>
          {pending > 0 && <CornerCount count={pending}/>}
        </Pressable>
      : <span className="projects-logo" role="img" aria-label={`${project.name}${count}`} tabIndex={mode === 'collapsed' ? 0 : undefined} onContextMenu={context} onKeyDown={keys} {...tip}>
          {icon}{pending > 0 && <CornerCount count={pending}/>}
        </span>}
    {mode !== 'collapsed' && <span className="projects-block-text">
      <Pressable type="button" className="projects-block-name" aria-pressed={focused} title={`${project.name} · ${focused ? uiText('顯示全部專案') : uiText('只顯示此專案')}`}
        onClick={() => handlers.onFocusProject(project.id)} onContextMenu={context} onKeyDown={keys}>{project.name}</Pressable>
      <span className="projects-block-meta">
        {folded ? <span>{shownCount} {uiText("項")}</span> : mode === 'expanded'
          ? <><span className="projects-block-progress" aria-label={msg`進度 ${percent(progress)}`}><ProgressRing value={progress} size={14}/>{percent(progress)}</span><span className="projects-block-count">{shownCount} {uiText("項")}</span></>
          : stats.blocked > 0
            ? <span className="projects-block-blocked" data-status="blocked" aria-label={msg`受阻 ${stats.blocked}`}><Diamond size={11} strokeWidth={2.6} aria-hidden="true"/>{stats.blocked}</span>
            : <span className="projects-block-progress" aria-label={msg`進度 ${percent(progress)}`}>{percent(progress)}</span>}
      </span>
    </span>}
    {children}
  </div>
}

interface ChartProps {
  projects: TimelineProject[]
  range: { from: number; to: number }
  now: number
  dayPx: number
  mode: ColumnMode
  density: Density
  folded: ReadonlySet<string>
  expanded: ReadonlySet<string>
  focused: string | null
  stats: ReadonlyMap<string, ProjectStats>
  tipId: string | null
  handlers: LabelHandlers
  onToggleTask: (id: string) => void
  onOpenTask: (id: string) => void
  /** The full task page (a pill's ↗). */
  onOpenFull: (id: string) => void
  /** A pill's …: its small menu, under the button. */
  onTaskMenu: (task: TimelineTask, element: HTMLElement) => void
  /** The task open in the side panel, marked on its pill. */
  openTaskId: string | null
  /** The task whose card is showing. */
  cardTaskId: string | null
  onTaskTip: TaskTip
  /** «/» in the corner above the labels. */
  corner: ReactNode
  /** Sub-project grouping while it is on; null draws every project as one block of pills. */
  grouping: Grouping | null
  onToggleGroup: (key: string) => void
  onToggleDone: (key: string) => void
}

/** What the chart needs to group a project by its sub-projects. */
interface Grouping {
  list: TimelineSubProjectInput[]
  /** Whether a group shows only its summary (the stored fold, the zoomed-out view, or a search's own folds). */
  folded: (key: string) => boolean
  /** Groups whose ✓ 已完成 chip is open. */
  doneOpen: ReadonlySet<string>
  /** Finished tasks go behind each group's chip (off while searching, hiding them or filtering for them). */
  foldDone: boolean
}
type Packed = ReturnType<typeof packRows>
/** A project's chart rows: one packed block, or its sub-project lanes. */
type BlockLayout = { kind: 'flat'; packed: Packed } | { kind: 'grouped'; lanes: Array<GroupLane<Packed>>; groups: number; rows: number }
const NO_ROWS: Packed = { pills: [], dots: [], rows: 0 }
/** A grouped lane's top, inside a calc(): the head, the group headers and the pill rows above it. */
const laneTop = (at: LaneAt) => `var(--block-short) + ${at.groups} * var(--group-h) + ${rowsDown(at.rows)}`
/** What every pill and dot of a block hands back to the page. */
interface RowHandlers {
  expanded: ReadonlySet<string>
  openTaskId: string | null
  cardTaskId: string | null
  onToggleTask: (id: string) => void
  onOpenTask: (id: string) => void
  onOpenFull: (id: string) => void
  onTaskMenu: (task: TimelineTask, element: HTMLElement) => void
  onTaskTip: TaskTip
}

const NO_STATS: ProjectStats = { pending: 0, blocked: 0, unread: 0 }

/** Rows above, as a length: each row is a pill and the gap under it. */
const rowsDown = (rows: number) => `${rows} * (var(--pill-h) + var(--row-gap))`

function Chart({ projects, range, now, dayPx, mode, density, folded, expanded, focused, stats, tipId, handlers, onToggleTask, onOpenTask, onOpenFull, onTaskMenu, openTaskId, cardTaskId, onTaskTip, corner, grouping, onToggleGroup, onToggleDone }: ChartProps) {
  useUiLocale()
  const x = useCallback((time: number) => (chartTime(time, range) - range.from) / DAY_MS * dayPx, [range.from, range.to, dayPx])
  const width = x(range.to)
  const { unit, ticks, groups } = useMemo(() => timeTicks(range, dayPx), [range, dayPx])
  // Packing is the costly part of a render; a zoom step or a menu toggle repacks only when its inputs move.
  const packed = useMemo(() => {
    const metrics = PILL[density]
    const options = { minWidth: metrics.height, gap: PILL_GAP, indent: CHILD_INDENT, dot: DOT, label: (task: TimelineTask, width: number) => labelLayout(task, width, metrics) }
    const pack = (tasks: TimelineTask[]) => packRows(tasks, expanded, x, options)
    return new Map(projects.map(({ project, tasks }): [string, BlockLayout] => {
      // Only a project with sub-projects groups; the rest keep one block, as without grouping.
      if (grouping && hasSubProjects(grouping.list, project.id)) {
        const laid = groupLanes(tasks, grouping.list, project.id, { folded: grouping.folded, doneOpen: key => grouping.doneOpen.has(key), foldDone: grouping.foldDone, pack })
        if (laid.lanes.length) return [project.id, { kind: 'grouped', ...laid }]
      }
      return [project.id, { kind: 'flat', packed: pack(tasks) }]
    }))
  }, [projects, expanded, x, density, grouping])
  const rowHandlers: RowHandlers = { expanded, openTaskId, cardTaskId, onToggleTask, onOpenTask, onOpenFull, onTaskMenu, onTaskTip }
  return <div className="projects-grid" data-unit={unit} data-col={mode} style={{ '--chart-w': `${width}px` } as CSSProperties}>
    <div className="projects-time">
      <div className="projects-time-corner">{corner}</div>
      <div className="projects-time-scale" aria-hidden="true">
        {groups.map((group, index) => <span key={group.time} className="projects-month" data-at={x(group.time)} data-next={x(groups[index + 1]?.time ?? range.to)}
          style={{ '--at': `${x(group.time)}px` } as CSSProperties}>{group.label}</span>)}
        {ticks.map(tick => <span key={tick.time} className="projects-week" style={{ left: x(tick.time) }}>{tick.label}</span>)}
        <span className="projects-today-label" style={{ left: x(now) }}>{uiText("今日")}</span>
      </div>
    </div>
    <div className="projects-blocks">
      {/* The range starts on a Monday, so a 7-day stripe from day 5 shades every weekend; months are too dense for it. */}
      <div className="projects-gridlines" aria-hidden="true" data-weekends={unit !== 'month' || undefined} style={{ '--day': `${dayPx}px` } as CSSProperties}>
        {ticks.map(tick => <span key={tick.time} style={{ left: x(tick.time) }}/>)}
        <span className="projects-today-line" style={{ left: x(now) }}/>
      </div>
      {projects.map((entry, blockIndex) => {
        const { project, tasks } = entry
        const leaves = leafTasks(tasks)
        const isFolded = leaves.length > 0 && folded.has(project.id)
        const layout = packed.get(project.id)!
        const label = (children?: ReactNode) => <ProjectLabel entry={entry} shownCount={leaves.length} folded={isFolded} mode={mode} focused={focused === project.id}
          stats={stats.get(project.id) ?? NO_STATS} tipId={tipId} handlers={handlers}>{children}</ProjectLabel>
        if (!isFolded && layout.kind === 'grouped') {
          // Each group: its header, then its own rows (tasks, the done chip, opened done work) as one list named by the header.
          const sections = layout.lanes.reduce<Array<{ head: GroupHead; rest: Array<Exclude<GroupLane<Packed>, { kind: 'group' }>>; id: string }>>((list, lane) => {
            if (lane.kind === 'group') list.push({ head: lane, rest: [], id: `projects-group-${blockIndex}-${list.length}` })
            else list[list.length - 1]?.rest.push(lane)
            return list
          }, [])
          return <section key={project.id} data-append-key={project.id} className="projects-block" aria-label={project.name} data-grouped
            style={{ height: `calc(${laneTop({ groups: layout.groups, rows: layout.rows })} + var(--block-pad) / 2)` }}>
            {label(sections.map(({ head, rest, id }) => <GroupLabel key={head.key} lane={head} id={id} controls={rest.length > 0} mode={mode} onToggle={() => onToggleGroup(head.key)}/>))}
            <div className="projects-track">
              {sections.map(({ head, rest, id }) => <Fragment key={head.key}>
                <GroupBar lane={head} x={x} font={PILL[density].font} tagged={mode === 'collapsed'} onToggle={() => onToggleGroup(head.key)}/>
                {rest.length > 0 && <div role="list" id={`${id}-rows`} aria-labelledby={`${id}-name`}>
                  {rest.map(lane => lane.kind === 'done'
                    ? <DoneChip key={`done:${lane.key}`} lane={lane} name={head.name} x={x} onToggle={() => onToggleDone(lane.key)}/>
                    : <PackedRows key={`rows:${lane.key}:${lane.done}`} packed={lane.packed} base={laneTop(lane.at)} handlers={rowHandlers}/>)}
                </div>}
              </Fragment>)}
            </div>
          </section>
        }
        const rows = isFolded ? NO_ROWS : layout.kind === 'flat' ? layout.packed : NO_ROWS
        // A folded or empty project is one short row; one row of compact pills is too short for two lines of label.
        const short = isFolded || rows.rows === 0 || (density === 'compact' && rows.rows === 1)
        return <section key={project.id} data-append-key={project.id} className="projects-block" aria-label={project.name} data-short={short || undefined} data-folded={isFolded || undefined}
          style={{ '--rows': Math.max(1, rows.rows) } as CSSProperties}>
          {label()}
          <div className="projects-track" role="list">
            {isFolded && <div role="listitem" className="projects-summary">
              <Pressable type="button" aria-label={msg`展開「${project.name}」的 ${leaves.length} 項任務`} onClick={() => handlers.onFold(project.id)}>
                {leaves.map(task => <span key={task.id} data-status={task.status} aria-hidden="true" title={`${STATUS_LABEL[task.status]} · ${task.title}`}
                  style={{ left: x(task.start), width: Math.max(5, x(task.end) - x(task.start)) }}/>)}
              </Pressable>
            </div>}
            {!isFolded && !tasks.length && <EmptyState className="projects-track-empty">{uiText("沒有符合的任務")}</EmptyState>}
            <PackedRows packed={rows} base="var(--block-pad)" handlers={rowHandlers}/>
          </div>
        </section>
      })}
    </div>
  </div>
}

/** Packed pills, their tree lines and rows of dots, from `base` (a length inside calc()) down. */
function PackedRows({ packed: { pills, dots }, base, handlers: { expanded, openTaskId, cardTaskId, onToggleTask, onOpenTask, onOpenFull, onTaskMenu, onTaskTip } }: { packed: Packed; base: string; handlers: RowHandlers }) {
  return <>
    {trees([...pills, ...dots]).map(({ parent, last }) => <span key={`tree:${parent.id}`} className="projects-tree" aria-hidden="true"
      style={{ left: parent.left + TREE_X, top: `calc(${base} + ${rowsDown(parent.row)} + var(--pill-h))`, height: `calc(${rowsDown(last - parent.row)} - var(--pill-h) / 2)` }}/>)}
    {pills.map(pill => <div key={pill.task.id} data-append-key={pill.task.id} role="listitem" className="projects-slot" data-child={pill.parent ? true : undefined}
      style={{ left: pill.left, top: `calc(${base} + ${rowsDown(pill.row)})`, width: pill.reach, '--bar-w': `${pill.width}px`, '--branch': branch(pill) } as CSSProperties}
      data-x={pill.left} data-shift-max={pill.shift || undefined}>
      <Pill pill={pill} expanded={expanded.has(pill.task.id)} open={pill.task.id === openTaskId} described={pill.task.id === cardTaskId}
        onToggle={() => onToggleTask(pill.task.id)} onOpen={() => onOpenTask(pill.task.id)} onOpenFull={() => onOpenFull(pill.task.id)}
        onMenu={element => onTaskMenu(pill.task, element)} onTip={onTaskTip}/>
    </div>)}
    {dots.map(row => <Dots key={`dots:${row.parent.id}`} row={row} base={base} openTaskId={openTaskId} cardTaskId={cardTaskId} onOpen={onOpenTask} onTip={onTaskTip}/>)}
  </>
}

type GroupHead = Extract<GroupLane<Packed>, { kind: 'group' }>

/**
 * A group's row in the project column: indented by depth, caret, name and count; the whole row folds it and
 * controls the group's list of rows, which its name labels. Collapsed, the name stays for screen readers only.
 */
function GroupLabel({ lane, id, controls, mode, onToggle }: { lane: GroupHead; id: string; controls: boolean; mode: ColumnMode; onToggle: () => void }) {
  useUiLocale()
  const { name, count, done, blocked, folded, depth } = lane
  // A top-level group after the first opens with a rule across the column and the chart (GroupBar draws its half).
  return <Pressable type="button" className="projects-group-label" data-depth={depth} data-rule={(depth === 0 && (lane.at.groups > 0 || lane.at.rows > 0)) || undefined} aria-expanded={!folded} aria-controls={controls ? `${id}-rows` : undefined}
    aria-label={msg`${folded ? uiText('展開') : uiText('收合')}「${name}」，${count} 項${done ? msg`，完成 ${done}` : ''}${blocked ? msg`，受阻 ${blocked}` : ''}`} title={mode === 'collapsed' ? msg`${name} · ${count} 項` : undefined}
    style={{ top: `calc(${laneTop(lane.at)})`, '--depth': depth } as CSSProperties} onClick={onToggle}>
    <span className="projects-group-caret" aria-hidden="true">{folded ? <ChevronRight size={14} strokeWidth={2.4}/> : <ChevronDown size={14} strokeWidth={2.4}/>}</span>
    <span className={`projects-group-name${mode === 'collapsed' ? ' projects-sr-only' : ''}`} id={`${id}-name`}>{name}</span>
    {mode !== 'collapsed' && <>
      <span className="projects-group-count">{count}</span>
      {blocked > 0 && <span className="projects-block-blocked" data-status="blocked" aria-hidden="true"><Diamond size={10} strokeWidth={2.6}/>{blocked}</span>}
    </>}
  </Pressable>
}

/**
 * A group's header row on the chart: a thin line over its dates while open; folded, one
 * bar over them split by how many of its tasks are in each status, with its name, count
 * and how many are done. The words slide with the scroll like a pill's label.
 */
function GroupBar({ lane, x, font, tagged, onToggle }: {
  lane: GroupHead; x: (time: number) => number; font: number
  /** The column is collapsed: an open group's line carries its name, sliding with the scroll. */
  tagged: boolean
  onToggle: () => void
}) {
  useUiLocale()
  const left = x(lane.start), width = Math.max(24, x(lane.end) - left)
  const base = laneTop(lane.at)
  const rule = lane.depth === 0 && (lane.at.groups > 0 || lane.at.rows > 0) && <span className="projects-group-rule" aria-hidden="true" style={{ top: `calc(${base})` }}/>
  if (!lane.folded) {
    const tag = 8 + textWidth(lane.name, font - 1) + 8
    return <>{rule}<span className="projects-group-span" aria-hidden="true" style={{ left, width, top: `calc(${base} + var(--group-h) / 2)` }}/>
      {tagged && <div className="projects-group-slot" aria-hidden="true" data-x={left} data-shift-max={Math.max(0, width - tag) || undefined}
        style={{ left, top: `calc(${base} + (var(--group-h) - var(--pill-h)) / 2)`, width: tag }}>
        <span className="projects-group-tag" data-slide>{lane.name}</span>
      </div>}</>
  }
  const facts = [msg`${lane.count} 項`, lane.done ? msg`完成 ${lane.done}` : '', lane.blocked ? msg`受阻 ${lane.blocked}` : ''].filter(Boolean).join(' · ')
  const text = `${lane.name} · ${facts}`
  const need = 10 + textWidth(text, font) + 12
  // The column's row names and folds the group for keyboards and screen readers; the bar is the pointer's shortcut.
  return <>{rule}<div className="projects-group-slot" data-x={left} data-shift-max={Math.max(0, width - need) || undefined}
    style={{ left, top: `calc(${base} + (var(--group-h) - var(--pill-h)) / 2)`, width: Math.max(width, need), '--bar-w': `${width}px` } as CSSProperties}>
    <Pressable type="button" className="projects-group-summary" tabIndex={-1} aria-hidden="true" title={msg`展開「${lane.name}」`} onClick={onToggle}>
      <span className="projects-group-bar" aria-hidden="true">{lane.mix.map(segment => <span key={segment.status} data-status={segment.status} style={{ flexGrow: segment.count }}/>)}</span>
      <span className="projects-group-text" data-slide>{text}</span>
    </Pressable>
  </div></>
}

/** ✓ 已完成 N: a group's finished tasks in one chip at their first date; open, they pack in the rows under it. */
function DoneChip({ lane, name, x, onToggle }: { lane: Extract<GroupLane<Packed>, { kind: 'done' }>; name: string; x: (time: number) => number; onToggle: () => void }) {
  useUiLocale()
  const left = x(lane.start), chip = 10 + 14 + 6 + textWidth(msg`已完成 ${lane.count}`, 12) + 6 + 14 + 10
  return <div role="listitem" className="projects-group-slot" data-x={left} data-shift-max={Math.max(0, x(lane.end) - left - chip) || undefined}
    style={{ left, top: `calc(${laneTop(lane.at)})`, width: chip }}>
    {/* A plain box slides, carrying the button: translating the button itself costs a scroll step far more. */}
    <span className="projects-done-slide" data-slide>
      <Pressable type="button" className="projects-done-chip" data-status="done" aria-expanded={lane.open}
        aria-label={msg`${lane.open ? uiText('收合') : uiText('展開')}「${name}」已完成的 ${lane.count} 項`} onClick={onToggle}>
        <Check size={13} strokeWidth={2.8} aria-hidden="true"/>{uiText("已完成")} {lane.count}
        {lane.open ? <ChevronDown size={13} strokeWidth={2.4} aria-hidden="true"/> : <ChevronRight size={13} strokeWidth={2.4} aria-hidden="true"/>}
      </Pressable>
    </span>
  </div>
}

/** A chart element that follows the horizontal scroll: its slot's two bounds and the offset last written to it. */
interface Follower { element: HTMLElement; a: number; b: number; value: number }
/** The parts of the chart that follow the horizontal scroll, read after each render. */
interface ScrollFollowers { pills: Follower[]; months: Follower[]; clipped: HTMLElement[]; clip: number }

const offset = (element: HTMLElement) => parseFloat(element.style.translate) || 0
/** The sliding parts of the pills, group summaries and done chips that can slide (packing left them room), the month names, and what is clipped under the project column. */
function scrollFollowers(chart: HTMLElement): ScrollFollowers {
  const pills: Follower[] = []
  for (const slot of chart.querySelectorAll<HTMLElement>('.projects-slot, .projects-group-slot')) {
    const parts = slot.querySelectorAll<HTMLElement>('[data-slide]')
    // A slot that can no longer slide (a zoom or a repack took its room) drops what an earlier scroll left on it.
    if (!slot.dataset.shiftMax) { for (const part of parts) if (part.style.translate) part.style.translate = ''; continue }
    const a = Number(slot.dataset.x) || 0, b = Number(slot.dataset.shiftMax) || 0
    for (const part of parts) pills.push({ element: part, a, b, value: offset(part) })
  }
  return {
    pills,
    months: [...chart.querySelectorAll<HTMLElement>('.projects-month')].map(month => ({ element: month, a: Number(month.dataset.at) || 0, b: Number(month.dataset.next) || 0, value: offset(month) })),
    clipped: [...chart.querySelectorAll<HTMLElement>('.projects-time-scale, .projects-gridlines, .projects-track')],
    clip: NaN
  }
}
/**
 * Moves what sticks to the project column's edge, given how far the chart is scrolled (`left`, in timeline px).
 * Each element gets its own `translate` (no layout), written only when it changes, so a scroll step touches the few
 * pills and the month crossing the edge, never the whole chart (an inherited variable on the scroller restyled every pill).
 */
function followScroll(parts: ScrollFollowers, left: number) {
  // A pill starting left of the view slides its label right to stay 8px clear of the column, up to the room packing left.
  for (const part of parts.pills) {
    const shift = Math.max(0, Math.min(left + 8 - part.a, part.b))
    if (shift === part.value) continue
    part.value = shift
    part.element.style.translate = shift ? `${shift}px` : ''
  }
  // A month's name stays 8px in from the column until the next month is 44px away.
  for (const month of parts.months) {
    const shift = Math.max(0, Math.min(left + 8, month.b - 44) - month.a)
    if (shift === month.value) continue
    month.value = shift
    month.element.style.translate = shift ? `${shift}px` : ''
  }
  // The column's surfaces are translucent: what scrolls under it is clipped rather than covered.
  if (left !== parts.clip) {
    parts.clip = left
    for (const element of parts.clipped) element.style.clipPath = `inset(-12px -12px -12px ${left}px)`
  }
}

/** An expanded parent and the row of its last sub-task (a summary row or its dots): the tree line runs that far down. */
function trees(items: Array<{ row: number; parent?: TreeParent }>): Array<{ parent: TreeParent; last: number }> {
  const out = new Map<string, { parent: TreeParent; last: number }>()
  for (const { row, parent } of items) if (parent && row > (out.get(parent.id)?.last ?? -1)) out.set(parent.id, { parent, last: row })
  return [...out.values()]
}
/** A sub-task's branch: from the tree line under its parent's chevron to where it starts. */
const branch = (item: { left: number; parent?: TreeParent }) => item.parent ? `${item.left - item.parent.left - TREE_X}px` : undefined

/**
 * The last level of an expanded parent: one dot per sub-task at its start
 * date, filled in its status colour (尚未開始 a ring), on a faint guide line.
 * Hovering or keyboard focus shows its card (the name, status and dates); a
 * click opens it like a pill.
 */
function Dots({ row, base, openTaskId, cardTaskId, onOpen, onTip }: {
  row: PlacedDots; base: string; openTaskId: string | null; cardTaskId: string | null; onOpen: (id: string) => void; onTip: TaskTip
}) {
  return <div role="listitem" className="projects-dots" data-child
    style={{ left: row.left, top: `calc(${base} + ${rowsDown(row.row)})`, width: row.reach, '--branch': branch(row) } as CSSProperties}>
    {row.dots.map(({ task, at }) => <Pressable key={task.id} type="button" className="projects-dot" data-status={task.status} data-open={task.id === openTaskId || undefined}
      style={{ left: at - row.left }} aria-label={`${task.title}，${STATUS_LABEL[task.status]}，${percent(task.progress)}${task.unread ? uiText('，有新進度') : ''}`} aria-current={task.id === openTaskId || undefined}
      aria-describedby={task.id === cardTaskId ? TASK_CARD_ID : undefined} onClick={() => onOpen(task.id)}
      onPointerEnter={event => onTip(task, event.currentTarget, true)} onPointerLeave={() => onTip(null)} onPointerDown={() => onTip(null)}
      onFocus={event => { if (focusVisible(event.currentTarget)) onTip(task, event.currentTarget, true) }} onBlur={() => onTip(null)}>
      {task.unread && <span className="projects-dot-unread" aria-hidden="true"/>}
    </Pressable>)}
  </div>
}

/**
 * The hidden projects, pinned under the column: their logos in one row (the
 * last slot ＋N when they do not fit), or EyeOff and a count while collapsed.
 */
function HiddenTray({ entries, width, mode, onShow, onContext, onManage }: {
  entries: TimelineProject[]; width: number; mode: ColumnMode
  onShow: (id: string) => void; onContext: LabelHandlers['onContext']; onManage: () => void
}) {
  useUiLocale()
  if (mode === 'collapsed') return <div className="projects-tray" role="group" aria-label={uiText("已隱藏的專案")}>
    <Pressable type="button" className="projects-tray-count" aria-label={msg`已隱藏 ${entries.length} 個專案`} title={uiText("已隱藏的專案")} onClick={onManage}><EyeOff size={15} aria-hidden="true"/>{entries.length}</Pressable>
  </div>
  // Padding 10 each side, the EyeOff mark 16 + gap 6, then 24px logos 6 apart.
  const fit = Math.max(1, Math.floor((width - 20 - 22 + 6) / 30))
  const overflow = entries.length > fit
  const shown = overflow ? entries.slice(0, fit - 1) : entries
  return <div className="projects-tray" role="group" aria-label={uiText("已隱藏的專案")}>
    <EyeOff className="projects-tray-mark" size={16} aria-hidden="true"/>
    {shown.map(({ project }) => <Pressable key={project.id} data-append-key={project.id} type="button" className="projects-tray-logo" aria-label={msg`顯示「${project.name}」`} title={msg`顯示「${project.name}」`}
      onClick={() => onShow(project.id)} onContextMenu={event => { event.preventDefault(); onContext(project.id, event.currentTarget, { x: event.clientX, y: event.clientY }) }}
      onKeyDown={contextKeys(element => onContext(project.id, element))}>
      <ProjectIcon project={project} size={24}/>
    </Pressable>)}
    {overflow && <Pressable type="button" className="projects-tray-more" aria-label={msg`另有 ${entries.length - shown.length} 個隱藏的專案`} onClick={onManage}>+{entries.length - shown.length}</Pressable>}
  </div>
}

/**
 * 進度良好: done, or past half way with nothing in its way; 進行中: the rest that moves; 待審核: waiting on the user;
 * 等待依賴: held by other tasks, a line of its own only while any is (never counted as 受阻); 受阻: stopped, needs a hand.
 */
const DIGEST: Array<{ key: 'good' | 'active' | 'review' | 'waiting' | 'blocked'; label: string; status: TimelineStatus }> = [
  { key: 'good', get label() { return uiText('進度良好') }, status: 'done' }, { key: 'active', get label() { return uiText('進行中') }, status: 'active' },
  { key: 'review', get label() { return uiText('待審核') }, status: 'review' }, { key: 'waiting', get label() { return uiText('等待依賴') }, status: 'waiting' }, { key: 'blocked', get label() { return uiText('受阻') }, status: 'blocked' }
]
function Digest({ projects }: { projects: TimelineProject[] }) {
  useUiLocale()
  const { total, digest } = useMemo(() => {
    let total = 0
    const digest: Record<(typeof DIGEST)[number]['key'], string[]> = { good: [], active: [], review: [], waiting: [], blocked: [] }
    const visit = (task: TimelineTask) => {
      if (task.children.length) return task.children.forEach(visit)
      total++
      const key = rules[task.status].digest[task.progress < 0.5 ? 0 : task.progress >= 0.5 ? 1 : 2]
      if (key) digest[key as keyof typeof digest].push(task.title)
    }
    for (const project of projects) project.tasks.forEach(visit)
    return { total, digest }
  }, [projects])
  return <div className="projects-digest">
    <p className="projects-digest-lead">{projects.length} {uiText("個專案、")}{total} {uiText("項任務：")}</p>
    <ViewList aria-label={uiText("任務狀態摘要")}>
    {DIGEST.filter(row => row.key !== 'waiting' || digest.waiting.length > 0).map(({ key, label, status }) => <ListItem key={key} className="projects-digest-row" data-status={status}>
      <span className="projects-pill-icon"><StatusGlyph status={status} size={11}/></span>
      <div className="projects-digest-text">
        <strong>{label}<span className="projects-digest-count">（{digest[key].length}）</span></strong>
        {digest[key].length > 0 && <p title={digest[key].join('、')}>
          {digest[key].slice(0, 3).join('、')}{digest[key].length > 3 && msg`，還有 ${digest[key].length - 3} 項`}
        </p>}
      </div>
    </ListItem>)}
    </ViewList>
  </div>
}

function CloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  useUiLocale()
  return <Pressable type="button" className="projects-side-close" aria-label={label} title={uiText("關閉")} onClick={onClose}><X size={18} aria-hidden="true"/></Pressable>
}

function TaskList({ tasks, projects, openTask, covered, cardTaskId, onOpen, onClose, onTip }: {
  tasks: TimelineTask[]
  /** What the digest above the list sums up. */
  projects: TimelineProject[]
  openTask: string | null; covered: boolean; cardTaskId: string | null; onOpen: (id: string) => void; onClose: () => void; onTip: TaskTip
}) {
  useUiLocale()
  return <Drawer as="aside" className="projects-list projects-side-panel" aria-label={uiText("任務清單")} hidden={covered}>
    <PageHeader className="projects-side-head"><h2>{uiText("任務清單")}</h2><CloseButton label={uiText("關閉任務清單")} onClose={onClose}/></PageHeader>
    <Digest projects={projects}/>
    {!tasks.length ? <EmptyState className="projects-list-empty">{uiText("沒有符合的任務")}</EmptyState>
    : <ViewList onScroll={() => onTip(null)}>{tasks.map(task => <ListItem key={task.id} data-append-key={task.id} data-status={task.status}>
      <Pressable type="button" aria-current={task.id === openTask || undefined} aria-describedby={task.id === cardTaskId ? TASK_CARD_ID : undefined} onClick={() => onOpen(task.id)}
        onPointerEnter={event => onTip(task, event.currentTarget)} onPointerLeave={() => onTip(null)} onPointerDown={() => onTip(null)}
        onFocus={event => { if (focusVisible(event.currentTarget)) onTip(task, event.currentTarget, true) }} onBlur={() => onTip(null)}>
        <span className="projects-pill-icon"><StatusGlyph status={task.status} size={11}/></span>
        <span className="projects-list-title">{task.title}</span>{task.unread && <span className="projects-list-dot" role="img" aria-label={uiText("有新進度")}/>}<span className="projects-list-pct">{percent(task.progress)}</span>
      </Pressable>
    </ListItem>)}</ViewList>}
  </Drawer>
}

/** A task's full name and where it stands: the card a pill or a list row shows on hover or keyboard focus. */
function TaskCard({ task, now, box }: { task: TimelineTask; now: number; box: React.RefObject<HTMLDivElement | null> }) {
  useUiLocale()
  return <Tooltip ref={box} id={TASK_CARD_ID} className="projects-task-card" data-status={task.status}>
    <strong>{task.title}{task.children.length > 0 && <span className="projects-task-card-sub">{uiText("（含")} {task.children.length} {uiText("項子任務）")}</span>}</strong>
    <span className="projects-task-card-status">
      <span className="projects-pill-icon"><StatusGlyph status={task.status} size={11}/></span>{STATUS_LABEL[task.status]}<span className="projects-task-card-pct">{percent(task.progress)}</span>
    </span>
    <span className="projects-task-card-dates">{monthDay(task.start, now)} → {monthDay(task.end, now)}</span>
    {task.heldUntil != null && <span className="projects-task-card-dates">{uiText("開始時間")} {startAtLabel(task.heldUntil, now)}</span>}
  </Tooltip>
}

/** The page's height when the host has not said: the host passes the room it has as `height`. */
const PAGE_HEIGHT = 640
/** A side-panel rect the host overlays: where its owner chat or task panel goes. */
export interface SideReport {
  panel: SidePanel | null
  task: boolean
  mode: 'docked' | 'drawer' | null
  left: number; top: number; width: number; height: number
  /** A menu, card or tooltip of this page is open; the host hides its panel so it does not cover them. */
  raised: boolean
}

/**
 * The projects page: every project's tasks on one timeline that takes the
 * page, the project column inside it (three densities by its width), hidden
 * projects in a tray under the column, and one right panel (task list here;
 * the owner's chat or an opened task drawn by the host over the slot this page
 * reports), docked or as a drawer. The toolbar is the page's first row.
 * Layout: docs/design/2026-11-25-projects-canvas-layout.md.
 *
 * Host params: `openTask` (the task the host shows), `deleted` (JSON ids),
 * `completedRevision`, `agentName`, `agentUnread`, `agentAsk` ('true'),
 * `height` (px), `sideClosed` (a nonce: a new value closes the list or chat).
 * Events: `openTask` (id), `closeTask`, `openFull` (id), `copyTitle` (text),
 * `focus` (project id or null), `side` (SideReport), `escape` (nothing left to close here).
 */
export function ProjectsWorkbench({ host, state, now: fixedNow }: {
  host: ViewBridge; state: ViewState
  /** Tests pin the clock. */
  now?: number
}) {
  useUiLocale()
  const { active, params } = state
  const { data, completed, isSettled } = useTimelineData(host, state)
  const [mountedAt] = useState(() => Date.now())
  const now = fixedNow ?? data?.sampledAt ?? mountedAt
  const send = useCallback((name: string, value?: unknown) => { try { host.emit(name, value ?? null) } catch { /* the host is gone */ } }, [host])

  const [prefs, update] = useLayoutPrefs(host)
  const hidden = useMemo<ReadonlySet<string>>(() => new Set(prefs.hidden ?? []), [prefs.hidden])
  const applyHidden = useCallback((next: Iterable<string>) => update(current => ({ ...current, hidden: [...next] })), [update])
  const projectId = validId(params.projectId), projectRequestId = validId(params.projectRequestId)
  const requestKey = projectId && projectRequestId ? JSON.stringify([projectId, projectRequestId]) : null
  const handledRequest = useRef<string | null>(null)
  const [revealedClosed, setRevealedClosed] = useState<ReadonlySet<string>>(new Set())
  const [selectedProject, setSelectedProject] = useState<string | null>(null)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [positionRequest, setPositionRequest] = useState<string | null>(null)
  // Manual project choices supersede a pending search, including while a read is in flight.
  const setHidden = (next: Iterable<string>) => {
    handledRequest.current = requestKey
    setPositionRequest(null)
    setProjectError(null)
    setSelectedProject(null)
    applyHidden(next)
  }
  // The task the host shows over the right panel; this page asks for one and marks its pill.
  const openTask = validId(params.openTask)
  const setOpenTask = useCallback((id: string) => send('openTask', id), [send])
  const closeTask = useCallback(() => send('closeTask'), [send])
  const openFull = useCallback((id: string) => send('openFull', id), [send])
  const [statuses, setStatuses] = useState<ReadonlySet<StatusFilter>>(new Set())
  const [attention, setAttention] = useState(false)
  const [hideDone, setHideDone] = useState(false)
  const [showMinor, setShowMinor] = useState(false)
  const [sort, setSort] = useState<TimelineSort>('start')
  const [zoom, setZoom] = useState(1)
  const far = zoom < FAR_ZOOM
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const [projectFolds, setProjectFolds] = useState<ReadonlySet<string>>(new Set())
  const [searchFolds, setSearchFolds] = useState<ReadonlySet<string>>(new Set())
  const folded = needle ? searchFolds : projectFolds
  const setFolded = needle ? setSearchFolds : setProjectFolds
  const search = (value: string) => {
    setQuery(value)
    setSearchFolds(new Set())
    setSearchGroupFolds(new Set())
  }
  // Sub-project groups fold on their own: the user's folds, a search's (starting open), and, zoomed out past
  // FAR_DAY_PX, everything folded but what was opened there; zooming back shows the user's folds again.
  const [groupFolds, setGroupFolds] = useState<ReadonlySet<string>>(new Set())
  const [searchGroupFolds, setSearchGroupFolds] = useState<ReadonlySet<string>>(new Set())
  const [farOpen, setFarOpen] = useState<ReadonlySet<string>>(new Set())
  const [doneOpen, setDoneOpen] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { if (!far) setFarOpen(current => current.size ? new Set() : current) }, [far])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [menu, setMenu] = useState<Menu | null>(null)
  const triggers = { projects: useRef<HTMLButtonElement>(null), status: useRef<HTMLButtonElement>(null), sort: useRef<HTMLButtonElement>(null), more: useRef<HTMLButtonElement>(null), zoom: useRef<HTMLButtonElement>(null) }
  const closeMenu = (refocus: boolean) => { const open = menu; setMenu(null); if (refocus && open) triggers[open].current?.focus() }
  const toggleMenu = (next: Menu) => setMenu(current => current === next ? null : next)

  // Deleted here, maybe not gone from the last read yet.
  const deletedIds = useMemo(() => parseIds(params.deleted), [params.deleted])
  const timeline = useMemo(() => {
    if (!data) return []
    const gone = new Set(deletedIds), live = new Set(data.tasks.map(task => task.id))
    const tasks = [...completed.filter(task => !live.has(task.id)), ...data.tasks].filter(task => !gone.has(task.id))
    return buildTimeline({ projects: data.projects.filter(project => project.status !== 'closed' || revealedClosed.has(project.id)), tasks, items: data.items.filter(item => !gone.has(item.id)), now })
  }, [data, completed, deletedIds, now, revealedClosed])
  const pending = useMemo(() => new Map(Object.entries(data?.pending ?? {}).filter(([, count]) => typeof count === 'number')), [data])
  const allIds = timeline.map(entry => entry.project.id)
  const chosen = useMemo(() => timeline.filter(entry => selectedProject ? entry.project.id === selectedProject : !hidden.has(entry.project.id)), [timeline, hidden, selectedProject])
  const hiddenEntries = useMemo(() => timeline.filter(entry => selectedProject ? entry.project.id !== selectedProject : hidden.has(entry.project.id)), [timeline, hidden, selectedProject])
  const effectiveHidden = useMemo(() => new Set(hiddenEntries.map(entry => entry.project.id)), [hiddenEntries])
  const subProjects = data?.subProjects
  const shown = useMemo(() => chosen.flatMap(entry => {
    const nameMatch = entry.project.name.toLowerCase().includes(needle)
    const view = { statuses, attention, hideDone, showMinor: showMinor || !!needle, sort }
    let tasks = viewTasks(entry.tasks, { ...view, query: nameMatch ? '' : needle })
    // A search for a sub-project's name shows that group's tasks (and its child groups'), besides the titles that match.
    const nodes = needle && !nameMatch && subProjects?.length ? matchingSubProjects(subProjects, entry.project.id, needle) : null
    if (nodes?.size) {
      const inGroup = viewTasks(entry.tasks.filter(task => task.subProjectId && nodes.has(task.subProjectId)), view)
      const covered = new Set(flatTasks(inGroup).map(task => task.id))
      tasks = sortTasks([...inGroup, ...tasks.filter(task => !covered.has(task.id))], sort)
    }
    return nameMatch || tasks.length ? [{ ...entry, tasks }] : []
  }), [chosen, statuses, attention, hideDone, showMinor, sort, needle, subProjects])
  const stats = useMemo(() => new Map(timeline.map(entry => {
    const tasks = flatTasks(entry.tasks)
    return [entry.project.id, { pending: pending.get(entry.project.id) ?? 0, blocked: tasks.filter(task => task.status === 'blocked').length, unread: tasks.filter(task => task.unread).length }]
  })), [timeline, pending])
  const groupable = useMemo(() => !!subProjects?.length && chosen.some(entry => hasSubProjects(subProjects, entry.project.id)), [subProjects, chosen])
  const grouped = groupable && prefs.grouping !== false
  const groupFolded = useCallback((key: string) => needle ? searchGroupFolds.has(key) : far ? !farOpen.has(key) : groupFolds.has(key), [needle, far, searchGroupFolds, farOpen, groupFolds])
  const setGroupFolded = needle ? setSearchGroupFolds : far ? setFarOpen : setGroupFolds
  // A group's fold: what the set holds is folded, except zoomed out, where it holds the opened ones.
  const toggleGroup = useCallback((key: string) => setGroupFolded(current => toggle(current, key)), [setGroupFolded])
  const toggleDone = useCallback((key: string) => setDoneOpen(current => toggle(current, key)), [])
  // Finished work folds into each group's chip unless the view narrows what shows: a search, hiding it, 需處理 or any status filter.
  const foldDone = !needle && !hideDone && !attention && !statuses.size
  const grouping = useMemo<Grouping | null>(() => grouped && subProjects ? { list: subProjects, folded: groupFolded, doneOpen, foldDone } : null, [grouped, subProjects, groupFolded, doneOpen, foldDone])
  const minorCount = chosen.reduce((sum, entry) => sum + entry.tasks.filter(task => task.minor).length, 0)
  // The digest sums up what the chart can show: minor tasks only while they are on it.
  const summed = useMemo(() => needle ? shown : showMinor ? chosen : chosen.map(entry => ({ ...entry, tasks: entry.tasks.filter(task => !task.minor) })), [needle, shown, showMinor, chosen])
  const waiting = useMemo(() => attentionCount(chosen), [chosen])
  // Focused: the user narrowed the page to exactly one project.
  const focused = chosen.length === 1 && (hiddenEntries.length > 0 || selectedProject === chosen[0].project.id) ? chosen[0].project.id : null
  // The host picks the owner from `focus` (that project's, or Atelier's with several shown) and passes what the button shows.
  useEffect(() => { if (active) send('focus', focused) }, [active, focused, send])
  const agentName = params.agentName || null
  const agentUnread = Math.max(0, Math.floor(Number(params.agentUnread ?? 0)) || 0)
  const agentAsk = params.agentAsk === 'true'

  const selectProject = useCallback((id: string, ids: string[]) => {
    setSelectedProject(id)
    applyHidden(ids.filter(other => other !== id))
  }, [applyHidden])
  const focusProject = (id: string) => {
    setQuery('')
    handledRequest.current = requestKey
    setPositionRequest(null)
    setProjectError(null)
    if (focused === id) { setSelectedProject(null); applyHidden([]) }
    else selectProject(id, allIds)
  }
  useEffect(() => {
    if (!active || !requestKey || handledRequest.current === requestKey || !isSettled() || !data || !projectId) return
    handledRequest.current = requestKey
    const project = data.projects.find(project => project.id === projectId)
    if (!project) {
      setProjectError(uiText('找不到搜尋指定的專案，專案可能已刪除。請重新搜尋。'))
      setPositionRequest(null)
      return
    }
    setProjectError(null)
    if (project.status === 'closed') setRevealedClosed(current => new Set([...current, projectId]))
    selectProject(projectId, data.projects.filter(project => project.status !== 'closed' || revealedClosed.has(project.id) || project.id === projectId).map(project => project.id))
    setQuery('')
    setProjectFolds(current => new Set([...current].filter(id => id !== projectId)))
    setStatuses(new Set()); setAttention(false); setHideDone(false); setShowMinor(true)
    setMenu(null)
    setPositionRequest(requestKey)
  }, [active, requestKey, projectId, isSettled, data, selectProject, revealedClosed])
  const hideProject = (id: string) => setHidden([...effectiveHidden, id])
  const showProject = (id: string) => setHidden([...effectiveHidden].filter(other => other !== id))

  // Layout by the page's own width (spec §5, §7).
  const { ref: pageRef, width } = useWidth<HTMLDivElement>()
  const defaults = pageDefaults(width)
  const density = prefs.density ?? defaults.density
  const panelW = clamp(prefs.panelWidth ?? PANEL_DEFAULT, PANEL_MIN, width > 0 ? Math.max(PANEL_MIN, Math.min(PANEL_MAX, width / 2)) : PANEL_MAX)
  const docked = width === 0 || (width >= DOCK_PAGE_MIN && width - panelW - PANEL_GAP >= DOCK_CHART_MIN)
  const side: SidePanel | null = prefs.panel === undefined ? (docked ? 'agent' : null) : prefs.panel === 'none' ? null : prefs.panel
  const sideOpen = Boolean(side || openTask)
  const crowded = timeline.reduce((total, entry) => total + entry.tasks.length, 0) >= 18
  const chosenColumn = prefs.columnWidth ?? (crowded && width >= 820 ? Math.max(152, defaults.column) : defaults.column)
  const chartRoom = width - (docked && sideOpen ? panelW + PANEL_GAP : 0)
  const squeezed = width > 0 && chosenColumn > COL_MIN && chartRoom - chosenColumn < CHART_WITH_COLUMN_MIN
  const labelW = squeezed ? COL_MIN : chosenColumn
  const mode = columnMode(labelW)
  const setColumn = (next: number) => update(current => ({ ...current, columnWidth: next }))
  const toggleColumn = () => update(current => labelW > COL_MIN
    ? { ...current, columnWidth: COL_MIN, columnRestore: labelW }
    : { ...current, columnWidth: current.columnRestore && current.columnRestore > COL_MIN ? current.columnRestore : defaults.column > COL_MIN ? defaults.column : 152 })
  const setPanelWidth = (next: number | undefined) => update(current => ({ ...current, panelWidth: next === undefined ? undefined : Math.round(next) }))
  // A toolbar button opens its panel; pressing the shown one closes it. Over an opened task, it closes the task and shows that panel.
  const pressSide = (kind: SidePanel) => {
    if (openTask) { closeTask(); update(current => ({ ...current, panel: kind })); return }
    update(current => ({ ...current, panel: side === kind ? 'none' : kind }))
  }
  const closeSide = useCallback(() => update(current => ({ ...current, panel: 'none' })), [update])
  // An Escape the host caught (focus in its chat) closes the list or the chat: each new `sideClosed` value, never the first one seen.
  const sideClosed = params.sideClosed ?? null
  const seenSideClosed = useRef(sideClosed)
  useEffect(() => {
    if (seenSideClosed.current === sideClosed) return
    seenSideClosed.current = sideClosed
    closeSide()
  }, [sideClosed, closeSide])
  // Escape in this page closes the top layer: the card (its own listener), the task, the list or the chat; past that it is the host's.
  useEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      if (openTask) closeTask()
      else if (side) closeSide()
      else send('escape')
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [active, side, openTask, closeSide, closeTask, send])

  // The collapsed column's tooltip card, after a short rest on a logo.
  const stage = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<{ id: string; top: number } | null>(null)
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(tipTimer.current), [])
  const onTip = useCallback((id: string | null, element?: HTMLElement) => {
    clearTimeout(tipTimer.current)
    if (!id || !element) { setTip(null); return }
    tipTimer.current = setTimeout(() => {
      const box = stage.current?.getBoundingClientRect(), at = element.getBoundingClientRect()
      if (box) setTip({ id, top: at.top - box.top + at.height / 2 })
    }, 300)
  }, [])
  useEffect(() => { if (mode !== 'collapsed') setTip(null) }, [mode])

  // The project context menu, at the pointer or under the focused logo/name.
  const contextTrigger = useRef<HTMLElement | null>(null)
  const [context, setContext] = useState<{ id: string; tray: boolean; x: number; y: number } | null>(null)
  const onContext = useCallback((id: string, element: HTMLElement, point?: { x: number; y: number }) => {
    const box = pageRef.current?.getBoundingClientRect(), at = element.getBoundingClientRect()
    if (!box) return
    contextTrigger.current = element
    setTip(null); clearTimeout(tipTimer.current)
    const x = (point?.x ?? at.left) - box.left, y = (point?.y ?? at.bottom) - box.top
    setContext({ id, tray: Boolean(element.closest('.projects-tray')), x: Math.max(4, Math.min(x, box.width - 196)), y: Math.max(4, Math.min(y, box.height - 140)) })
  }, [pageRef])
  const closeContext = (refocus: boolean) => { setContext(null); if (refocus && contextTrigger.current?.isConnected) contextTrigger.current.focus() }
  // A pill's … menu, under its button.
  const pillMenuTrigger = useRef<HTMLElement | null>(null)
  const [pillMenu, setPillMenu] = useState<{ task: TimelineTask; x: number; y: number } | null>(null)
  const onTaskMenu = useCallback((task: TimelineTask, element: HTMLElement) => {
    const box = pageRef.current?.getBoundingClientRect(), at = element.getBoundingClientRect()
    if (!box) return
    pillMenuTrigger.current = element
    setPillMenu(current => current?.task.id === task.id ? null : { task, x: Math.max(4, Math.min(at.right - 180 - box.left, box.width - 184)), y: Math.max(4, Math.min(at.bottom + 4 - box.top, box.height - 130)) })
  }, [pageRef])
  const closePillMenu = (refocus: boolean) => { setPillMenu(null); if (refocus && pillMenuTrigger.current?.isConnected) pillMenuTrigger.current.focus() }
  // The frame may not write the clipboard; the host copies.
  const copyTitle = (title: string) => send('copyTitle', title.slice(0, 500))
  const handlers: LabelHandlers = { onFold: id => setFolded(current => toggle(current, id)), onFocusProject: focusProject, onContext, onTip }

  // The task card: a pill's or a list row's full name, after a short rest or at once on keyboard focus.
  const [card, setCard] = useState<{ task: TimelineTask; from: 'chart' | 'list'; at: { left: number; top: number; right: number; bottom: number } } | null>(null)
  const cardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cardBox = useRef<HTMLDivElement>(null)
  useEffect(() => () => clearTimeout(cardTimer.current), [])
  const onTaskTip = useCallback<TaskTip>((task, element, now) => {
    clearTimeout(cardTimer.current)
    if (!task || !element) { setCard(current => current && null); return }
    const place = () => {
      const page = pageRef.current?.getBoundingClientRect(), box = element.getBoundingClientRect()
      if (!page || !element.isConnected) return
      setCard({ task, from: element.closest('.projects-list') ? 'list' : 'chart', at: { left: box.left - page.left, top: box.top - page.top, right: box.right - page.left, bottom: box.bottom - page.top } })
    }
    // On the chart the hover actions come first; the card follows after a longer rest.
    if (now) place(); else cardTimer.current = setTimeout(place, element.closest('.projects-list') ? 300 : 600)
  }, [pageRef])
  const hideCard = useCallback(() => onTaskTip(null), [onTaskTip])
  // Escape hides the card first; the panels' own Escape waits for the next press.
  useEffect(() => {
    if (!active || !card) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) { event.preventDefault(); hideCard() } }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [active, card, hideCard])

  // Zoom keeps the moment under the pointer (or the middle) in place.
  const { ref: scroller, width: chartWidth } = useWidth<HTMLDivElement>()
  const anchor = useRef<{ time: number; offset: number } | null>(null)
  const dayPx = DAY_PX * zoom
  // The card stays inside the chart's visible area (below its pill, above it near the bottom); a list row's card sits left of the panel.
  useLayoutEffect(() => {
    const element = cardBox.current, page = pageRef.current, chart = scroller.current
    if (!card || !element || !page) return
    const pageBox = page.getBoundingClientRect(), w = element.offsetWidth, h = element.offsetHeight
    let left: number, top: number
    if (card.from === 'chart' && chart) {
      const box = chart.getBoundingClientRect()
      const bounds = { left: box.left - pageBox.left + labelW + 6, right: box.right - pageBox.left - 6, top: box.top - pageBox.top + 6, bottom: box.bottom - pageBox.top - 6 }
      left = Math.max(bounds.left, Math.min(card.at.left, bounds.right - w))
      top = card.at.bottom + 6
      if (top + h > bounds.bottom) top = Math.max(bounds.top, card.at.top - 6 - h)
    } else {
      left = card.at.left - 8 - w
      top = Math.max(6, Math.min(card.at.top, pageBox.height - h - 6))
      if (left < 6) { left = Math.max(6, card.at.left); top = Math.min(card.at.bottom + 6, pageBox.height - h - 6) }
    }
    element.style.left = `${Math.round(left)}px`; element.style.top = `${Math.round(top)}px`
  }, [card, labelW, pageRef, scroller])
  const viewDays = chartWidth > 0 ? (chartWidth - labelW) / dayPx : 0
  const withMinor = showMinor || !!needle
  const range = useMemo(() => chartRange(timeline, now, { withMinor, minDays: Math.ceil(viewDays * 1.6) }), [timeline, now, withMinor, viewDays])
  const zoomTo = useCallback((next: number, offset?: number) => {
    const element = scroller.current
    const clamped = clampZoom(next)
    if (clamped === zoom) return
    if (element) {
      const at = offset !== undefined && offset > labelW ? offset : labelW + (element.clientWidth - labelW) / 2
      anchor.current = { time: range.from + (element.scrollLeft + at - labelW) / (DAY_PX * zoom) * DAY_MS, offset: at }
    }
    setZoom(clamped)
  }, [range.from, zoom, labelW, scroller])
  // After a zoom, the held moment returns under the pointer; when only the span grows (a wider view, a new task), what is on screen stays put.
  const shownFrom = useRef(range.from)
  // The last scroll the reader saw: reading scrollLeft after the span changed would already be clamped to the new width.
  const lastScroll = useRef(0)
  useLayoutEffect(() => {
    const element = scroller.current, held = anchor.current, before = shownFrom.current
    shownFrom.current = range.from
    if (!element) return
    if (held) {
      anchor.current = null
      element.scrollLeft = labelW + (held.time - range.from) / DAY_MS * dayPx - held.offset
    } else if (before !== range.from) element.scrollLeft = lastScroll.current + (before - range.from) / DAY_MS * dayPx
  }, [dayPx, range.from, labelW, scroller])
  /** The zoom that fits every task, minor ones too while they show, in the view. */
  const fitTasks = (tasks: TimelineTask[], includeToday = true) => {
    const element = scroller.current
    if (!tasks.length || !element) return
    let from = includeToday ? now : Infinity, to = includeToday ? now : -Infinity
    for (const task of tasks) {
      from = Math.min(from, chartTime(task.start, range))
      to = Math.max(to, chartTime(task.end, range))
    }
    const fitting = (element.clientWidth - labelW - 48) / ((to - from) / DAY_MS) / DAY_PX
    const next = clampZoom(fitting)
    // Sparse history may exceed the minimum zoom. Land on actual work instead of an empty midpoint.
    const held = !includeToday && fitting < ZOOM_MIN
      ? { time: from, offset: labelW + 24 }
      : { time: from + (to - from) / 2, offset: labelW + (element.clientWidth - labelW) / 2 }
    // Same zoom: no render follows, so centre now instead of leaving an anchor for a later one.
    if (next === zoom) element.scrollLeft = labelW + (held.time - range.from) / DAY_MS * dayPx - held.offset
    else { anchor.current = held; setZoom(next) }
  }
  const listed = useMemo(() => shown.flatMap(entry => flatTasks(entry.tasks)), [shown])
  const fitAll = () => fitTasks(listed)
  const zoomRef = useRef(zoomTo); zoomRef.current = zoomTo
  const zoomValue = useRef(zoom); zoomValue.current = zoom
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    // A trackpad pinch arrives as ctrl+wheel; ⌘/ctrl+wheel zooms anywhere, a plain wheel over the date scale zooms too.
    const wheel = (event: WheelEvent) => {
      const overScale = (event.target as Element | null)?.closest('.projects-time-scale')
      if (!event.ctrlKey && !event.metaKey && !overScale) return
      if (overScale && !event.ctrlKey && !event.metaKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      event.preventDefault()
      const box = element.getBoundingClientRect()
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      zoomRef.current(zoomValue.current * Math.exp(-delta / (event.ctrlKey && !event.metaKey ? 120 : 300)), event.clientX - box.left)
    }
    // Drag the background to pan; two fingers on a touch screen pinch.
    const touches = new Map<number, { x: number; y: number }>()
    let drag: { x: number; y: number; left: number; top: number; id: number } | null = null
    let pinch: { distance: number; zoom: number } | null = null
    const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }
    const down = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (event.pointerType === 'touch') {
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (touches.size === 2) { pinch = { distance: spread(), zoom: zoomValue.current }; drag = null }
        return
      }
      if (event.button !== 0 || target === element || target?.closest('button, a, input, [role="img"], .projects-block-label, .projects-time, .projects-tray')) return
      drag = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop, id: event.pointerId }
      element.setPointerCapture?.(event.pointerId)
      element.dataset.dragging = 'true'
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (pinch && touches.size === 2) {
          const [a, b] = [...touches.values()]
          const box = element.getBoundingClientRect()
          zoomRef.current(pinch.zoom * spread() / pinch.distance, (a.x + b.x) / 2 - box.left)
        }
        return
      }
      if (!drag || event.pointerId !== drag.id) return
      if (!(event.buttons & 1)) { drag = null; delete element.dataset.dragging; return }
      element.scrollLeft = drag.left - (event.clientX - drag.x)
      element.scrollTop = drag.top - (event.clientY - drag.y)
    }
    const up = (event: PointerEvent) => {
      touches.delete(event.pointerId)
      if (touches.size < 2) pinch = null
      if (drag && event.pointerId === drag.id) { drag = null; delete element.dataset.dragging }
    }
    element.addEventListener('wheel', wheel, { passive: false })
    element.addEventListener('pointerdown', down)
    element.addEventListener('pointermove', move)
    element.addEventListener('pointerup', up)
    element.addEventListener('pointercancel', up)
    return () => {
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('pointerdown', down)
      element.removeEventListener('pointermove', move)
      element.removeEventListener('pointerup', up)
      element.removeEventListener('pointercancel', up)
    }
  }, [scroller])
  // Today sits 30% in. Given where the oldest open work began, the view moves back to show it while today stays in sight.
  const scrollToToday = useCallback((smooth: boolean, openSince?: number) => {
    const element = scroller.current
    if (!element) return
    const span = element.clientWidth - labelW
    const at = (time: number) => (time - range.from) / DAY_MS * dayPx
    let left = at(now) - span * 0.3
    if (openSince !== undefined) left = Math.max(at(now) - span * 0.85, Math.min(left, at(openSince) - 12))
    if (typeof element.scrollTo === 'function') element.scrollTo({ left: Math.max(0, left), behavior: smooth ? 'smooth' : 'auto' })
    else element.scrollLeft = Math.max(0, left)
  }, [now, range.from, dayPx, labelW, scroller])
  // Start a new search at its first rows, including work outside the current horizontal window.
  // Polls leave the reader exactly where they were.
  const positionedQuery = useRef('')
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || positionedQuery.current === needle) return
    positionedQuery.current = needle
    if (!needle || !shown.length) return
    el.scrollTop = 0
    const first = shown.find(entry => entry.tasks.length)?.tasks[0]
    if (!first) return
    const at = (time: number) => (chartTime(time, range) - range.from) / DAY_MS * dayPx
    if (at(first.end) < el.scrollLeft || at(first.start) > el.scrollLeft + el.clientWidth - labelW - 56) {
      el.scrollLeft = Math.max(0, at(first.start) - 24)
    }
  }, [needle, shown, range, dayPx, labelW, scroller])
  const placed = useRef(false)
  const openSince = useMemo(() => listed.reduce((at, task) => task.status === 'done' ? at : Math.min(at, task.start), Infinity), [listed])
  useLayoutEffect(() => {
    if (placed.current || !scroller.current || chartWidth === 0) return
    placed.current = true
    scrollToToday(false, Number.isFinite(openSince) ? openSince : undefined)
  }, [scrollToToday, openSince, chartWidth, scroller])
  useLayoutEffect(() => {
    if (!active || !positionRequest || positionRequest !== requestKey || !scroller.current || chartWidth <= labelW) return
    const entry = shown.find(entry => entry.project.id === projectId)
    if (!entry || shown.length !== 1 || folded.has(entry.project.id)) return
    const tasks = flatTasks(entry.tasks)
    if (tasks.length) fitTasks(tasks, false)
    else scrollToToday(false)
    scroller.current.scrollTop = 0
    placed.current = true
    setPositionRequest(null)
  })
  // After every render and the scroll it settled on: the sticky labels and clips match the scroll. Scrolls follow in onScroll.
  const followers = useRef<ScrollFollowers | null>(null)
  useLayoutEffect(() => {
    const element = scroller.current
    followers.current = element ? scrollFollowers(element) : null
    if (element && followers.current) followScroll(followers.current, element.scrollLeft)
  })
  const zoomKey = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.key === '+' || event.key === '=') zoomTo(zoom * 1.25)
    else if (event.key === '-' || event.key === '_') zoomTo(zoom / 1.25)
    else if (event.key === '0') zoomTo(1)
    else return
    event.preventDefault()
  }

  // Where the host draws the owner chat or the task panel: the slot's rect in this page, sent on every change while active.
  const slot = useRef<HTMLDivElement>(null)
  const sent = useRef('')
  const raised = Boolean(menu || pillMenu || context || card)
  const reportSide = () => {
    if (!active) { sent.current = ''; return }
    const page = pageRef.current?.getBoundingClientRect(), box = slot.current?.getBoundingClientRect()
    const report: SideReport = {
      panel: side, task: Boolean(openTask), mode: sideOpen ? docked ? 'docked' : 'drawer' : null,
      left: box && page ? Math.round(box.left - page.left) : 0, top: box && page ? Math.round(box.top - page.top) : 0,
      width: box ? Math.round(box.width) : 0, height: box ? Math.round(box.height) : 0, raised
    }
    const key = JSON.stringify(report)
    if (key === sent.current) return
    sent.current = key
    send('side', report)
  }
  const reportRef = useRef(reportSide); reportRef.current = reportSide
  useLayoutEffect(() => { reportRef.current() })
  const slotShown = Boolean(openTask || side === 'agent') && sideOpen
  useEffect(() => {
    const element = slot.current, page = pageRef.current
    if (!element || !page || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => reportRef.current())
    observer.observe(element); observer.observe(page)
    return () => observer.disconnect()
  }, [slotShown, pageRef])

  const groupIds = () => grouping ? shown.flatMap(entry => groupKeys(entry.tasks, grouping.list, entry.project.id)) : []
  const expandAll = () => {
    setExpanded(new Set(listed.filter(task => task.children.length).map(task => task.id))); setFolded(new Set())
    const allGroups = groupIds()
    if (!allGroups.length) return
    if (needle) setSearchGroupFolds(new Set())
    else if (far) setFarOpen(new Set(allGroups))
    else setGroupFolds(new Set())
  }
  const collapseAll = () => {
    setExpanded(new Set())
    const allGroups = groupIds()
    if (!allGroups.length) return
    if (needle) setSearchGroupFolds(new Set(allGroups))
    else if (far) setFarOpen(new Set())
    else setGroupFolds(new Set(allGroups))
  }
  const foldable = shown.filter(entry => entry.tasks.length).map(entry => entry.project.id)
  const overview = foldable.length > 0 && foldable.every(id => folded.has(id))
  const zoomPct = `${Math.round(zoom * 100)}%`
  const contextEntry = context ? timeline.find(entry => entry.project.id === context.id) : undefined
  const tipEntry = tip ? timeline.find(entry => entry.project.id === tip.id) : undefined
  const tipStats = tip ? stats.get(tip.id) ?? NO_STATS : NO_STATS

  const toolbar = <div className="projects-toolbar" role="toolbar" aria-label={uiText("專案工具列")}>
    <div className="projects-tool">
      <Pressable ref={triggers.projects} type="button" className="projects-icon-btn" aria-haspopup="dialog" aria-expanded={menu === 'projects'} data-active={hiddenEntries.length > 0 || undefined}
        aria-label={msg`顯示的專案 ${chosen.length}/${timeline.length}`} title={uiText("顯示的專案")} onClick={() => toggleMenu('projects')}>
        <Layers size={16} aria-hidden="true"/><span className="projects-tool-value">{chosen.length}/{timeline.length}</span>
      </Pressable>
      {menu === 'projects' && <ProjectPopover label={uiText("選擇專案")} trigger={triggers.projects} onClose={closeMenu} className="projects-picker">
        <PageHeader><strong>{uiText("選擇專案")}</strong><Pressable type="button" className="projects-link" onClick={() => setHidden([])}>{uiText("全選")}</Pressable></PageHeader>
        <label className="projects-check">
          <Checkbox checked={hiddenEntries.length === 0} ref={element => { if (element) element.indeterminate = hiddenEntries.length > 0 && chosen.length > 0 }}
            onChange={event => setHidden(event.target.checked ? [] : allIds)}/>
          <span className="projects-check-icon"><Layers size={15} aria-hidden="true"/></span>{uiText("全部")}
        </label>
        {timeline.map(({ project }) => <label key={project.id} data-append-key={project.id} className="projects-check">
          <Checkbox checked={!effectiveHidden.has(project.id)} onChange={() => effectiveHidden.has(project.id) ? showProject(project.id) : hideProject(project.id)}/>
          <span className="projects-check-icon"><ProjectIcon project={project} size={15}/></span>{project.name}
        </label>)}
      </ProjectPopover>}
    </div>
    <div className="projects-tool">
      <Pressable ref={triggers.status} type="button" className="projects-icon-btn" aria-haspopup="dialog" aria-expanded={menu === 'status'} data-active={statuses.size > 0 || undefined}
        aria-label={msg`狀態篩選${statuses.size ? msg`，${statuses.size} 項` : ''}`} title={uiText("狀態篩選")} onClick={() => toggleMenu('status')}>
        <ListFilter size={16} aria-hidden="true"/>{statuses.size > 0 && <span className="projects-chip-count">{statuses.size}</span>}
      </Pressable>
      {menu === 'status' && <ProjectPopover label={uiText("任務狀態篩選")} trigger={triggers.status} onClose={closeMenu} className="projects-status-menu">
        <PageHeader><strong>{uiText("任務狀態篩選")}</strong><Pressable type="button" className="projects-link" onClick={() => setStatuses(new Set())}>{uiText("清除")}</Pressable></PageHeader>
        <div className="projects-status-chips">
          {FILTERS.map(filter => {
            const on = filter.key === 'all' ? statuses.size === 0 : statuses.has(filter.key)
            return <Pressable key={filter.key} type="button" className="projects-status-chip" data-status={filter.key} aria-pressed={on}
              onClick={() => setStatuses(current => filter.key === 'all' ? new Set() : toggle(current, filter.key as StatusFilter))}>
              <span className="projects-pill-icon"><StatusGlyph status={filter.key === 'all' ? 'all' : filter.key} size={12}/></span>{filter.label}
            </Pressable>
          })}
        </div>
      </ProjectPopover>}
    </div>
    <div className="projects-tool">
      <Pressable ref={triggers.sort} type="button" className="projects-icon-btn" aria-haspopup="menu" aria-expanded={menu === 'sort'} title={uiText("排序")} aria-label={uiText("排序")} onClick={() => toggleMenu('sort')}><ArrowDownUp size={16} aria-hidden="true"/></Pressable>
      {menu === 'sort' && <ProjectPopover role="menu" label={uiText("排序")} trigger={triggers.sort} onClose={closeMenu}>
        {SORTS.map(option => <MenuItem key={option.key} checked={sort === option.key} onSelect={() => { setSort(option.key); closeMenu(true) }}>{option.label}</MenuItem>)}
      </ProjectPopover>}
    </div>
    <Pressable type="button" className="projects-icon-btn" aria-pressed={hideDone} title={hideDone ? uiText('顯示已完成') : uiText('隱藏已完成')} aria-label={uiText("隱藏已完成")} onClick={() => setHideDone(on => !on)}><CircleCheckBig size={16} aria-hidden="true"/></Pressable>
    <Pressable type="button" className="projects-icon-btn projects-attention" aria-pressed={attention} title={uiText("需處理：只列出輪到你、或有表單等你回答的任務")} aria-label={msg`僅顯示需使用者處理，${waiting} 項`} onClick={() => setAttention(on => !on)}>
      <TriangleAlert size={16} aria-hidden="true"/>{waiting > 0 && <span className="projects-tool-value">{waiting}</span>}
    </Pressable>
    {groupable && <Pressable type="button" className="projects-icon-btn" aria-pressed={grouped} title={grouped ? uiText('取消子專案分組') : uiText('依子專案分組')} aria-label={uiText("依子專案分組")}
      onClick={() => update(current => ({ ...current, grouping: !grouped }))}><ListTree size={16} aria-hidden="true"/></Pressable>}
    <div className="projects-tool">
      <Pressable ref={triggers.more} type="button" className="projects-icon-btn" aria-haspopup="menu" aria-expanded={menu === 'more'} title={uiText("更多")} aria-label={uiText("更多")} onClick={() => toggleMenu('more')}><Ellipsis size={16} aria-hidden="true"/></Pressable>
      {menu === 'more' && <ProjectPopover role="menu" label={uiText("更多")} trigger={triggers.more} onClose={closeMenu}>
        <MenuItem kind="plain" checked={false} onSelect={() => { expandAll(); closeMenu(true) }}>{uiText("全部展開")}</MenuItem>
        <MenuItem kind="plain" checked={false} onSelect={() => { collapseAll(); closeMenu(true) }}>{uiText("全部收合")}</MenuItem>
        <MenuItem kind="checkbox" checked={withMinor} disabled={!!needle} onSelect={() => setShowMinor(on => !on)}>{uiText("顯示零碎任務（")}{minorCount}）</MenuItem>
        <div className="projects-menu-group" role="group" aria-label={uiText("列高")}>
          <MenuItem checked={density === 'comfortable'} onSelect={() => { update(current => ({ ...current, density: 'comfortable' })); closeMenu(true) }}>{uiText("舒適")}</MenuItem>
          <MenuItem checked={density === 'compact'} onSelect={() => { update(current => ({ ...current, density: 'compact' })); closeMenu(true) }}>{uiText("緊湊")}</MenuItem>
        </div>
      </ProjectPopover>}
    </div>
    <span className="projects-toolbar-gap"/>
    <div className="projects-search">
      <Search size={14} aria-hidden="true"/>
      <Input type="search" aria-label={uiText("搜尋專案或任務")} placeholder={uiText("搜尋專案或任務")} value={query}
        onChange={event => search(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
            event.stopPropagation()
            event.preventDefault()
            search('')
          }
        }}/>
      {query && <Pressable type="button" className="projects-icon-btn" aria-label={uiText("清除搜尋")} onClick={() => search('')}><X size={14} aria-hidden="true"/></Pressable>}
    </div>
    <Pressable type="button" className="projects-icon-btn" aria-label={uiText("專案總覽")} aria-pressed={overview} disabled={!foldable.length}
      title={overview ? uiText('展開各專案任務') : uiText('每個專案顯示一行')} onClick={() => setFolded(new Set(overview ? [] : foldable))}>
      {overview ? <ChevronsUpDown size={16} aria-hidden="true"/> : <ChevronsDownUp size={16} aria-hidden="true"/>}
    </Pressable>
    <div className="projects-tool">
      <Pressable ref={triggers.zoom} type="button" className="projects-icon-btn projects-zoom" aria-haspopup="menu" aria-expanded={menu === 'zoom'} aria-label={msg`縮放 ${zoomPct}`}
        title={msg`縮放：${IS_MAC ? '⌘' : 'Ctrl'}＋滾輪、雙指縮放，或在時間軸上按 + − 0`} onClick={() => toggleMenu('zoom')}>{zoomPct}</Pressable>
      {menu === 'zoom' && <ProjectPopover role="menu" align="end" label={uiText("縮放")} trigger={triggers.zoom} onClose={closeMenu}>
        {ZOOMS.map(level => <MenuItem key={level} checked={Math.abs(zoom - level) < 0.001} onSelect={() => { zoomTo(level); closeMenu(true) }}>{level * 100}%</MenuItem>)}
        <MenuItem kind="plain" checked={false} onSelect={() => { fitAll(); closeMenu(true) }}>{uiText("顯示全部時間")}</MenuItem>
        <MenuItem kind="plain" checked={false} onSelect={() => { scrollToToday(true); closeMenu(true) }}>{uiText("回到今天")}</MenuItem>
      </ProjectPopover>}
    </div>
    <span className="projects-toolbar-divider" aria-hidden="true"/>
    <Pressable type="button" className="projects-icon-btn" aria-pressed={side === 'list'} aria-label={uiText("任務清單")} title={uiText("任務清單")} onClick={() => pressSide('list')}><List size={17} aria-hidden="true"/></Pressable>
    <Pressable type="button" className="projects-icon-btn projects-agent-btn" aria-pressed={side === 'agent'} title={agentName ? msg`Agent 對話：${agentName}` : uiText('Agent 對話')}
      aria-label={msg`Agent 對話${agentUnread ? msg`，${agentUnread} 則未讀` : ''}${agentAsk ? uiText('，有問題等你回答') : ''}`} onClick={() => pressSide('agent')}>
      <MessageSquare size={16} aria-hidden="true"/>
      {agentUnread > 0 && <span className="projects-badge" aria-hidden="true">{agentUnread > 9 ? '9+' : agentUnread}</span>}
      {agentAsk && <span className="projects-badge-dot" aria-hidden="true"/>}
    </Pressable>
  </div>

  const pageHeight = clamp(Math.round(Number(params.height)) || PAGE_HEIGHT, 240, 12000)
  return <div ref={pageRef} className="projects-page" data-density={density} data-col={mode} data-side={sideOpen ? docked ? 'docked' : 'drawer' : undefined}
    style={{ '--side-w': `${panelW}px`, height: pageHeight } as CSSProperties}>
    {toolbar}
    {projectError && <p className="projects-empty" role="alert">{projectError}</p>}
    <div className="projects-body">
      <div ref={stage} data-append-scope={JSON.stringify([needle, mode, grouping, ...statuses])} className="projects-stage" style={{ '--label-w': `${labelW}px` } as CSSProperties}>
        <div ref={scroller} className="projects-chart" role="region" tabIndex={0} aria-label={uiText("專案時間軸")} aria-keyshortcuts="+ - 0" onKeyDown={zoomKey}
          onScroll={event => {
            const left = event.currentTarget.scrollLeft
            lastScroll.current = left
            if (followers.current) followScroll(followers.current, left)
            if (card) hideCard()
          }}>
          {!data ? <LoadingSkeleton label={uiText("專案時間軸")}/>
          : !timeline.length ? <EmptyState className="projects-empty">{uiText("還沒有專案。")}</EmptyState>
          : !chosen.length ? <EmptyState className="projects-empty">{uiText("沒有顯示的專案。")}<Button type="button" onClick={() => setHidden([])}>{uiText("全部顯示")}</Button></EmptyState>
          : !shown.length ? <EmptyState className="projects-empty">{uiText("找不到符合的專案或任務。")}<Button type="button" onClick={() => search('')}>{uiText("顯示全部")}</Button></EmptyState>
          : <Chart projects={shown} range={range} now={now} dayPx={dayPx} mode={mode} density={density} folded={folded} expanded={expanded}
            focused={focused} stats={stats} tipId={tip?.id ?? null} handlers={handlers} onToggleTask={id => setExpanded(current => toggle(current, id))} onOpenTask={setOpenTask} openTaskId={openTask}
            onOpenFull={openFull} onTaskMenu={(task, element) => { hideCard(); onTaskMenu(task, element) }}
            cardTaskId={card?.task.id ?? null} onTaskTip={onTaskTip} grouping={grouping} onToggleGroup={toggleGroup} onToggleDone={toggleDone}
            corner={<Pressable type="button" className="projects-column-toggle" aria-label={labelW > COL_MIN ? uiText('收合專案欄') : uiText('展開專案欄')} title={squeezed ? uiText('時間軸太窄，專案欄先收合') : labelW > COL_MIN ? uiText('收合專案欄') : uiText('展開專案欄')}
              disabled={squeezed} onClick={toggleColumn}>{labelW > COL_MIN ? <ChevronsLeft size={16} aria-hidden="true"/> : <ChevronsRight size={16} aria-hidden="true"/>}</Pressable>}/>}
          {hiddenEntries.length > 0 && <HiddenTray entries={hiddenEntries} width={labelW} mode={mode} onShow={showProject} onContext={onContext} onManage={() => setMenu('projects')}/>}
        </div>
        {chosen.length > 0 && <Separator className="projects-column-resize" label={uiText("調整專案欄寬度（雙擊還原）")} value={labelW} min={COL_MIN} max={COL_MAX}
          onDrag={(start, dx) => setColumn(snapColumn(start + dx))} onStep={direction => setColumn(stepColumn(labelW, direction))}
          onReset={() => update(current => ({ ...current, columnWidth: undefined, columnRestore: undefined }))}/>}
        {tip && tipEntry && <Tooltip id="projects-tip" className="projects-tip" style={{ top: tip.top }}>
          <strong>{tipEntry.project.name}</strong>
          <span>{uiText("進度")} {percent(tipEntry.progress)}</span>
          {tipStats.blocked > 0 && <span data-status="blocked">{uiText("受阻")} {tipStats.blocked}</span>}
          {tipStats.pending > 0 && <span>{uiText("待處理")} {tipStats.pending}</span>}
          {tipStats.unread > 0 && <span>{uiText("未讀")} {tipStats.unread}</span>}
        </Tooltip>}
      </div>
      {sideOpen && <div className="projects-side" data-mode={docked ? 'docked' : 'drawer'}>
        <Separator className="projects-side-resize" label={uiText("調整右側面板寬度（雙擊還原）")} value={panelW} min={PANEL_MIN} max={PANEL_MAX}
          onDrag={(start, dx) => setPanelWidth(clamp(start - dx, PANEL_MIN, PANEL_MAX))} onStep={direction => setPanelWidth(clamp(panelW - direction * PANEL_STEP, PANEL_MIN, PANEL_MAX))}
          onReset={() => setPanelWidth(undefined)}/>
        {side === 'list' && <TaskList tasks={listed} projects={summed} openTask={openTask} covered={Boolean(openTask)} cardTaskId={card?.task.id ?? null} onOpen={setOpenTask} onClose={closeSide} onTip={onTaskTip}/>}
        {(openTask || side === 'agent') && <div ref={slot} className="projects-side-slot" aria-hidden="true"/>}
      </div>}
    </div>
    {card && <TaskCard task={card.task} now={now} box={cardBox}/>}
    {pillMenu && <ProjectPopover role="menu" label={`「${pillMenu.task.title}」`} trigger={pillMenuTrigger} onClose={closePillMenu} className="projects-context-menu projects-pill-menu" style={{ left: pillMenu.x, top: pillMenu.y }}>
      <MenuItem kind="plain" checked={false} onSelect={() => { setOpenTask(pillMenu.task.id); closePillMenu(false) }}>{uiText("在任務面板開啟")}</MenuItem>
      <MenuItem kind="plain" checked={false} onSelect={() => { openFull(pillMenu.task.id); closePillMenu(false) }}>{uiText("在完整頁面開啟")}</MenuItem>
      <MenuItem kind="plain" checked={false} onSelect={() => { copyTitle(pillMenu.task.title); closePillMenu(true) }}>{uiText("複製標題")}</MenuItem>
    </ProjectPopover>}
    {context && contextEntry && <ProjectPopover role="menu" label={`「${contextEntry.project.name}」`} trigger={contextTrigger} onClose={closeContext} className="projects-context-menu" style={{ left: context.x, top: context.y }}>
      {context.tray
        ? <MenuItem kind="plain" checked={false} onSelect={() => { showProject(context.id); closeContext(false) }}>{uiText("顯示專案")}</MenuItem>
        : <MenuItem kind="plain" checked={false} onSelect={() => { hideProject(context.id); closeContext(false); scroller.current?.focus({ preventScroll: true }) }}>{uiText("隱藏專案")}</MenuItem>}
      <MenuItem kind="plain" checked={false} onSelect={() => { setHidden(allIds.filter(other => other !== context.id)); closeContext(false) }}>{uiText("只顯示此專案")}</MenuItem>
      <MenuItem kind="plain" checked={false} disabled={hiddenEntries.length === 0} onSelect={() => { setHidden([]); closeContext(false) }}>{uiText("顯示全部專案")}</MenuItem>
    </ProjectPopover>}
  </div>
}

function toggle<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value); else next.add(value)
  return next
}
