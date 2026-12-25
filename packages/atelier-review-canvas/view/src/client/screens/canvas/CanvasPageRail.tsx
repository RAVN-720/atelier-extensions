import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { useLayoutEffect, useRef } from 'react'
import { ListChecks } from 'lucide-react'
import type { CanvasDetail, CanvasPage } from '../../../shared/contracts/canvas'
import { textLang } from '../../../shared/stage-decision'
import { openItems, pageThreads, updatedPages } from '../../canvas/canvas-model'
import type { WorkspaceClient } from '../../transport'
import { reducedMotion } from '../viewer-springs'
import { CountBadge, PageFace } from './canvas-ui'

/** The pages of a canvas: number, title, how many things to change, whether it was looked at. */
export function CanvasPageRail({ client, detail, pages, pageId, round, onPick, onRound }: {
  client: WorkspaceClient
  detail: CanvasDetail
  pages: CanvasPage[]
  pageId: string
  /** How many of the last round's items are answered. */
  round: { answered: number; total: number } | null
  onPick: (id: string) => void
  onRound: () => void
}) {
  useUiLocale()
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const rail = ref.current, current = rail?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!rail || !current || typeof rail.scrollTo !== 'function') return
    rail.scrollTo({ top: current.offsetTop - (rail.clientHeight - current.offsetHeight) / 2, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [pageId])
  const updated = updatedPages(detail)
  return <nav ref={ref} className="cv-rail" aria-label={uiText("頁")}>
    {round && <Pressable type="button" className="cv-round-link" onClick={onRound}><ListChecks size={15} aria-hidden="true"/><span>{uiText("上一輪的意見")}</span><b>{round.answered}/{round.total}</b></Pressable>}
    {pages.map((page, index) => {
      const fresh = updated.includes(page.id)
      const seen = detail.seen[page.id] !== undefined && !fresh
      return <Pressable key={page.id} type="button" className="cv-thumb" aria-current={page.id === pageId || undefined} data-seen={seen || undefined} data-result={page.result} onClick={() => onPick(page.id)}>
        <PageFace client={client} canvasId={detail.canvas.id} page={page}/>
        <span className="cv-thumb-row">
          <b>{index + 1}</b><span lang={textLang(page.title)}>{page.title}</span>
          {fresh ? <i className="cv-new">{uiText("有更新")}</i> : !seen && <i className="cv-unseen" role="img" aria-label={uiText("新的頁")}/>}
          <CountBadge count={openItems(pageThreads(detail.doc, detail.threads, page.id))}/>
        </span>
      </Pressable>
    })}
  </nav>
}
