import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem } from '../../../../../../../view-ui/Layout'
import { useEffect, useMemo } from 'react'
import type { CanvasHost } from '../../../shared/contracts/canvas'
import type { CanvasState } from '../../canvas/canvas-store'
import type { WorkspaceClient } from '../../transport'
import { useCanvases, useCanvasState } from '../../canvas/useCanvases'
import { TaskCanvases, TaskCanvasHost } from './TaskCanvases'
import { UnsentRow } from './UnsentWords'
import { TaskPage } from '../pages/TaskPage'
import { pageUpdated, TaskPageHost, unreadReplies } from '../pages/page-kinds'
import { boardFocus } from './board-focus'

/** What the host's task tab strip needs of one task page (docs/task-pages.md). */
export interface PageTab { id: string; key: string; title: string; kind: string | null; decisionVisitId: string | null; createdAt?: number; unread: number; updated: boolean }

const settledOf = (state: CanvasState) => state.host !== 'unknown'

/** The same canvas entry in a chat, owner, matter, or the personal workspace. On a task, `page` shows that one task page instead of the list. */
export function HostCanvases({ client, host, revision, active = true, showList = true, page, allowScripts = false, onPages, onOpenPage, onFile }: {
  client: WorkspaceClient; host: CanvasHost; revision?: number; active?: boolean; showList?: boolean
  /** The task page the host's tab shows; its view replaces the list. */
  page?: string | null
  /** The overlay runs an HTML page's scripts; the phone does not. */
  allowScripts?: boolean
  /** The pages as tabs: name, kind and what changed since they were opened. */
  onPages?: (pages: PageTab[], settled: boolean) => void
  /** The send sheet asks to look at a doc, html or ext page: the host selects its tab. */
  onOpenPage?: (canvasId: string) => void
  /** A file an extension page names: the host opens it on that page. */
  onFile?: (path: string, canvasId: string) => void
}) {
  useUiLocale()
  const { store, canvases } = useCanvases(client, host, revision)
  const state = useCanvasState(store, value => value)
  useEffect(() => {
    if (!active) return
    const refresh = () => { if (document.visibilityState !== 'hidden') void store.refresh() }
    const interval = window.setInterval(refresh, 5000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(interval); window.removeEventListener('focus', refresh) }
  }, [store, active])
  useEffect(() => { for (const canvas of canvases) void store.open(canvas.id) }, [store, canvases])
  const tabs = useMemo(() => canvases.map((canvas): PageTab => ({ id: canvas.id, key: canvas.key, title: canvas.title, kind: canvas.kind ?? null, decisionVisitId: canvas.decisionVisitId,
    createdAt: canvas.createdAt, unread: unreadReplies(canvas, state.details[canvas.id]), updated: pageUpdated(state.details[canvas.id]) })), [canvases, state.details])
  const settled = settledOf(state), tabsText = JSON.stringify(tabs)
  const pagesRef = useLatest(onPages)
  useEffect(() => { pagesRef.current?.(JSON.parse(tabsText) as PageTab[], settled) }, [tabsText, settled, pagesRef])
  const openRef = useLatest(onOpenPage)
  useEffect(() => store.onOpenPage(id => openRef.current?.(id)), [store, openRef])
  const shownPage = page ? canvases.find(canvas => canvas.id === page) : undefined
  // A task has no viewer: what asks for one (a test report row) opens the canvas's tab on that page.
  const task = host.kind === 'task', view = state.view
  useEffect(() => {
    if (!task || !view) return
    store.closeView()
    if (view.pageId) boardFocus.set({ canvasId: view.canvasId, pageId: view.pageId })
    openRef.current?.(view.canvasId)
  }, [task, view, store, openRef])
  const results = canvases.flatMap(canvas => (state.details[canvas.id]?.selections ?? []).map(choice => ({ canvas, choice })))
  const loose = store.unsent().filter(word => !canvases.some(canvas => canvas.id === word.canvasId))
  return <TaskPageHost.Provider value={{ allowScripts }}>
    <div hidden={!showList || !!shownPage}><TaskCanvases store={store} canvases={canvases}/>
    {!!results.length && <List className="cv-host-choices" aria-label={uiText("已選定的提案")}>{results.map(({ canvas, choice }) => <ListItem key={choice.id} data-append-key={choice.id}><strong>{canvas.title}</strong>：{choice.labels.join('、')}</ListItem>)}</List>}
    {!!loose.length && <List className="cv-items" aria-label={uiText("尚未送出")}>{loose.map(word => <UnsentRow key={word.key} store={store} state={state} word={word}/>)}</List>}
    </div>
    {shownPage && <TaskPage key={shownPage.id} store={store} page={shownPage} shown={active} onFile={path => onFile?.(path, shownPage.id)}/>}
    {!task && <TaskCanvasHost store={store} active={active}/>}
  </TaskPageHost.Provider>
}

function useLatest<T>(value: T) {
  const ref = useMemo(() => ({ current: value }), []) // eslint-disable-line react-hooks/exhaustive-deps
  ref.current = value
  return ref
}
