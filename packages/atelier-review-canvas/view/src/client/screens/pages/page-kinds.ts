import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { createContext } from 'react'
import { CodeXml, FileText, FlaskConical, Images, LayoutTemplate, Puzzle, ScrollText, type LucideIcon } from 'lucide-react'
import type { CanvasDetail, CanvasSummary, TaskPageKind } from '../../../shared/contracts/canvas'
import { isWaiting, roundItems, updatedPages } from '../../canvas/canvas-model'
import { formatDecisionTime } from '../../../shared/stage-decision'

/** The keys the host's task tabs also know (its task-tabs.ts). */
export const SUMMARY_KEY = 'summary'
export const TEST_REPORT_KEY = 'test-report'

/** What the mounting app allows its pages: the overlay runs HTML pages' scripts, the phone does not yet. */
export const TaskPageHost = createContext<{ allowScripts: boolean }>({ allowScripts: false })

/** Older daemons send no kind: their pages are canvases. */
export const pageKind = (page: Pick<CanvasSummary, 'kind'>): TaskPageKind => page.kind ?? 'canvas'
export type PageView = 'canvas' | 'doc' | 'html' | 'blocks' | 'ext'
export const pageView = (page: Pick<CanvasSummary, 'kind'>): PageView => { const kind = pageKind(page); return kind === 'canvas' || kind === 'doc' || kind === 'html' || kind === 'blocks' ? kind : 'ext' }
/** The page id a doc, html, blocks or ext page is marked seen under. */
export const BODY_PAGE = 'body'

const KIND_LABEL: Record<PageView, string> = { get canvas() { return uiText('畫布') }, get doc() { return uiText('文件') }, html: 'HTML', get blocks() { return uiText('版面') }, get ext() { return uiText('擴充') } }
export const kindLabel = (page: Pick<CanvasSummary, 'kind'>) => KIND_LABEL[pageView(page)]
export function pageIcon(page: Pick<CanvasSummary, 'kind' | 'key'>): LucideIcon {
  const view = pageView(page)
  if (view === 'canvas') return page.key === TEST_REPORT_KEY ? FlaskConical : Images
  if (view === 'doc') return page.key === SUMMARY_KEY ? ScrollText : FileText
  if (view === 'blocks') return LayoutTemplate
  return view === 'html' ? CodeXml : Puzzle
}

/** Who wrote it: a step's name, or the task's chat. */
export const producerName = (page: Pick<CanvasSummary, 'producer'>) => page.producer ? page.producer.name ?? (page.producer.nodeId ? '' : uiText('對話')) : ''

/** Changed since the person last opened it: a canvas's pages, or the one `body` of the other kinds (the daemon lists it in `changedPages`). */
export const pageUpdated = (detail: CanvasDetail | undefined): boolean => !!detail && updatedPages(detail).length > 0

/** New replies on a canvas, from its read detail when there is one. */
export const unreadReplies = (page: CanvasSummary, detail?: CanvasDetail) => (detail?.canvas ?? page).counts.unread ?? 0
/** Items an earlier round sent that wait on the person: reported, or still with the stage. */
export const waitingItems = (page: CanvasSummary, detail?: CanvasDetail) => detail ? roundItems(detail).filter(({ item }) => isWaiting(item)).length : page.counts.sent + page.counts.done + page.counts.not_done

/** The page bar's facts: `2 則新回覆 · 6 頁 · 第 2 版 · 上一輪的意見 3 · Agent UAT · 12/3` for a canvas, `規格 · 第 3 版 · 12/3 14:20` for blocks, `Dev · 12/3 14:20` for the rest. */
export function pageFacts(page: CanvasSummary, detail?: CanvasDetail): string {
  const view = pageView(page), date = new Date(page.updatedAt)
  if (view === 'blocks') return [producerName(page), page.rev > 1 ? msg`第 ${page.rev} 版` : '', formatDecisionTime(page.updatedAt)].filter(Boolean).join(' · ')
  if (view !== 'canvas') return [producerName(page), formatDecisionTime(page.updatedAt)].filter(Boolean).join(' · ')
  const unread = unreadReplies(page, detail), waiting = waitingItems(page, detail)
  return [unread ? msg`${unread} 則新回覆` : '', msg`${page.pageCount} 頁`, page.rev > 1 ? msg`第 ${page.rev} 版` : '', waiting ? msg`上一輪的意見 ${waiting}` : '',
    producerName(page), `${date.getMonth() + 1}/${date.getDate()}`].filter(Boolean).join(' · ')
}
