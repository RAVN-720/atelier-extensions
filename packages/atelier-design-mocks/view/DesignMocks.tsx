import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { List, ListItem } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import type { DesignMockList, DesignMockView } from '../src/contracts'
import type { ViewBridge, ViewMediaRequest, ViewState } from './bridge'
import { useDesignMockPreview } from './images'

/** Confirmed lists per task, so a state change shows the last read at once. */
const lists = new Map<string, DesignMockList>()
/** A refresh error shows only after this many failed reads in a row. */
const FAILURES_SHOWN = 2

/**
 * One list query per task shared by every mounted panel: a read in flight is
 * joined, never dropped, so revision churn cannot starve a slow first list; a
 * refresh asked for meanwhile runs once after it.
 */
type ListQuery = { failures: number; reading: boolean; again: boolean; listeners: Set<() => void> }
const queries = new Map<string, ListQuery>()
const queryFor = (taskId: string) => {
  let query = queries.get(taskId)
  if (!query) queries.set(taskId, query = { failures: 0, reading: false, again: false, listeners: new Set() })
  return query
}

function readList(view: ViewBridge, taskId: string, refresh: boolean) {
  const query = queryFor(taskId)
  if (query.reading) { if (refresh) query.again = true; return }
  query.reading = true
  const settle = (apply: () => void) => {
    apply()
    query.reading = false
    for (const listener of [...query.listeners]) listener()
    if (query.again) { query.again = false; readList(view, taskId, false) }
  }
  // A promise even when a bridge answers or throws synchronously.
  new Promise<unknown>(resolve => resolve(view.call('design.list', { taskId }))).then(value => settle(() => {
    const next = value as DesignMockList | null
    if (!next || !Array.isArray(next.pages)) return
    query.failures = 0
    const confirmed = lists.get(taskId)
    if (!confirmed || confirmed.revision !== next.revision) lists.set(taskId, next)
  }), () => settle(() => { query.failures++ }))
}

export function resetDesignMockListsForTests() { lists.clear(); queries.clear() }

type Item = { page: string; mock: DesignMockView }

/** The gallery's order: per page, the approved version first, then the options waiting for a pick. */
export function designMockItems(list: DesignMockList): Item[] {
  return list.pages.flatMap(page => [...(page.current ? [page.current] : []), ...page.candidates].map(mock => ({ page: page.page, mock })))
}

export function designMockName(item: Item): string {
  return [item.page, item.mock.label, item.mock.status === 'candidate' ? uiText('待選') : null].filter(Boolean).join(' · ')
}

/** The host gallery request: this view supplies the order and names, the host reads full images through `design.image`. */
export function designMockMedia(taskId: string, list: DesignMockList, openId: string): ViewMediaRequest {
  return {
    title: uiText('設計稿'),
    items: designMockItems(list).map(({ page, mock }) => ({ id: mock.id, page, width: mock.width, height: mock.height, label: mock.label, caption: mock.caption, status: mock.status })),
    openId,
    image: { procedure: 'design.image', input: { taskId }, key: 'mockId', progressive: true }
  }
}

function useViewState(view: ViewBridge) {
  const [state, setState] = useState<ViewState | null>(null)
  useEffect(() => view.onState(setState), [view])
  return state
}

/**
 * 設計稿 on a task's detail (slot `task.detail`): the task's design mocks,
 * grouped by page. Empty until the first list arrives and when the task has
 * none. Re-read on mount and on every host revision; the confirmed list
 * stays through refreshes and failed reads.
 */
export function DesignMocksPanel({ view }: { view: ViewBridge }) {
  useUiLocale()
  const state = useViewState(view)
  const taskId = state?.params.taskId ?? null
  const revision = state?.revision
  const [, setTick] = useState(0)
  const list = taskId ? lists.get(taskId) ?? null : null
  const opening = useRef(false)
  const lastRevision = useRef<{ taskId: string | null; revision?: number } | null>(null)

  useEffect(() => {
    if (!taskId) return
    const listeners = queryFor(taskId).listeners
    const listener = () => setTick(tick => tick + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [taskId])

  useEffect(() => {
    if (!taskId || !state?.active) return
    // A first read for this panel joins one in flight; a later revision asks for a fresh read.
    const previous = lastRevision.current
    lastRevision.current = { taskId, revision }
    readList(view, taskId, previous?.taskId === taskId)
    // state.active gates the read; a revision or task change re-reads.
  }, [view, taskId, revision, state?.active]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!taskId || !list || list.pages.length === 0) return null
  const stale = queryFor(taskId).failures >= FAILURES_SHOWN
  const open = (mock: DesignMockView, target: HTMLElement) => {
    if (opening.current) return
    opening.current = true
    view.openMedia(designMockMedia(taskId, list, mock.id)).catch(() => {}).finally(() => {
      opening.current = false
      target.focus({ preventScroll: true })
    })
  }
  return <section className="card mobile-stack design-mocks" aria-label={uiText("設計稿")}>
    <h2 className="section-label">{uiText("設計稿")}</h2>
    {list.pages.map(page => {
      const mocks = [...(page.current ? [page.current] : []), ...page.candidates]
      return <div className="design-mocks-page" key={page.page} role="group" aria-label={page.page}>
        <h3 className="design-mocks-page-name">{page.page}</h3>
        <List className="design-mocks-strip">
          {mocks.map(mock => <ListItem key={mock.id}>
            <DesignMockThumb view={view} taskId={taskId} mock={mock} page={page.page} retryKey={revision} onOpen={target => open(mock, target)}/>
          </ListItem>)}
        </List>
      </div>
    })}
    {stale && <p className="design-mocks-stale" role="status">{uiText("設計稿暫時無法更新")}</p>}
  </section>
}

function DesignMockThumb({ view, taskId, mock, page, retryKey, onOpen }: { view: ViewBridge; taskId: string; mock: DesignMockView; page: string; retryKey?: unknown; onOpen: (target: HTMLElement) => void }) {
  useUiLocale()
  const { src, failed } = useDesignMockPreview(view, taskId, mock, retryKey)
  const candidate = mock.status === 'candidate'
  const name = designMockName({ page, mock })
  const ratio = mock.width > 0 && mock.height > 0 ? `${mock.width} / ${mock.height}` : undefined
  return <Pressable type="button" className="design-mocks-thumb" data-status={mock.status} aria-label={msg`查看設計稿：${name}`} title={mock.caption ?? undefined}
    onClick={event => onOpen(event.currentTarget)}>
    <span className="design-mocks-frame" data-design-mock-thumb={mock.id} style={ratio ? { aspectRatio: ratio } : undefined}>
      {src ? <img src={src} alt="" draggable={false}/>
        : failed ? <span className="design-mocks-missing"><ImageOff size={18} aria-hidden="true"/><span>{uiText("無法顯示")}</span></span>
        : <LoadingSkeleton lines={2} label={msg`${name} 縮圖`}/>}
    </span>
    {(mock.label || candidate) && <span className="design-mocks-tags">
      {mock.label && <span className="design-mocks-label">{mock.label}</span>}
      {candidate && <span className="design-mocks-pending">{uiText("待選")}</span>}
    </span>}
  </Pressable>
}
