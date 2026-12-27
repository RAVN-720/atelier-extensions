import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { List, ListItem } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import type { DesignMockList, DesignMockView } from '@atelier-shared/contracts/design-mocks'
import type { ViewBridge, ViewMediaRequest, ViewState } from './bridge'
import { useList, usePreview } from './reads'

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
  const { value: list, failures } = useList(view, taskId, null, revision, !!state?.active)
  const opening = useRef(false)
  if (!taskId || !list || list.pages.length === 0) return null
  const stale = failures >= 2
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
  const { value: src, failures } = usePreview(view, taskId, mock, retryKey, true)
  const candidate = mock.status === 'candidate'
  const name = designMockName({ page, mock })
  const ratio = mock.width > 0 && mock.height > 0 ? `${mock.width} / ${mock.height}` : undefined
  return <Pressable type="button" className="design-mocks-thumb" data-status={mock.status} aria-label={msg`查看設計稿：${name}`} title={mock.caption ?? undefined}
    onClick={event => onOpen(event.currentTarget)}>
    <span className="design-mocks-frame" data-design-mock-thumb={mock.id} style={ratio ? { aspectRatio: ratio } : undefined}>
      {src ? <img src={src} alt="" draggable={false}/>
        : failures > 0 ? <span className="design-mocks-missing"><ImageOff size={18} aria-hidden="true"/><span>{uiText("無法顯示")}</span></span>
        : <LoadingSkeleton lines={2} label={msg`${name} 縮圖`}/>}
    </span>
    {(mock.label || candidate) && <span className="design-mocks-tags">
      {mock.label && <span className="design-mocks-label">{mock.label}</span>}
      {candidate && <span className="design-mocks-pending">{uiText("待選")}</span>}
    </span>}
  </Pressable>
}
