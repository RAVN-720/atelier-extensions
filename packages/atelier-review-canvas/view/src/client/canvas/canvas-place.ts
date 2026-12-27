import type { CanvasDetail, CanvasPage, CanvasSection } from '../../shared/contracts/canvas'
import { boundsOf, type ScreenComment } from '../screens/screen-comments'
import { sectionBlockId } from '../../shared/canvas-doc'
import { anchorImage, pageAnchor, rectOf, sectionAnchor } from './canvas-model'
import type { Place } from './canvas-store'

/** Only the source record and case labels participate in locating a comment. */
export interface CaseReport {
  recordId?: string
  cases: readonly { id: string; group?: string; title: string }[]
}

/**
 * The canvas page of a report case. Case ids are positions, so they only hold
 * while the canvas was made from the very record the report shows; otherwise
 * the case is looked up by its group and title, and only a single match counts.
 */
export function pageOfCase(detail: CanvasDetail, report: CaseReport, caseId: string): { page: CanvasPage; section: CanvasSection | null } | null {
  const source = detail.revisions.find(revision => revision.rev === detail.canvas.rev)?.recordId ?? null
  const all = detail.doc.pages.flatMap((page): Array<{ page: CanvasPage; section: CanvasSection | null; thing: CanvasPage | CanvasSection }> =>
    page.sections ? page.sections.map(section => ({ page, section, thing: section })) : [{ page, section: null, thing: page }])
  if (source === (report.recordId ?? null)) return all.find(({ thing }) => thing.sourceCaseId === caseId) ?? null
  const item = report.cases.find(entry => entry.id === caseId)
  const same = item ? all.filter(({ thing, section, page }) => thing.title === item.title && (section || page.group === item.group)) : []
  return same.length === 1 ? same[0] : null
}

/** Where a comment drawn on the old report viewer belongs; null when its page is on none of these canvases. */
export function placeOf(details: CanvasDetail[], report: CaseReport, comment: ScreenComment): Place | null {
  for (const detail of details) {
    const found = pageOfCase(detail, report, comment.caseId)
    if (!found) continue
    const { page, section } = found, blockId = section ? sectionBlockId(section.id, comment.side) : comment.side
    const bounds = boundsOf(comment.shape), { shape } = comment
    const anchor = !bounds || !(section ?? page).blocks.some(block => block.id === blockId) ? section ? sectionAnchor(page.id, section.id) : pageAnchor(page.id)
      : { pageId: page.id, blockId, shape: shape.kind === 'point' ? { kind: 'point' as const, ...shape.point } : { kind: 'region' as const, rect: rectOf({ x: bounds.left, y: bounds.top }, { x: bounds.right, y: bounds.bottom }) } }
    return { canvasId: detail.canvas.id, anchor, anchorRev: detail.canvas.rev, image: anchorImage(detail.doc, anchor) }
  }
  return null
}
