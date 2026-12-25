import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * Screen comments (畫面意見): the user's notes drawn on a test report's screenshots,
 * kept as a per-device draft and sent with the stage decision. Pure model only;
 * storage lives in `screen-comment-store.ts`, drawing in `TestReport.tsx`.
 */

/** A point on a screenshot, normalized to 0..1 of its width and height. */
export type NotePoint = { x: number; y: number }
/** Which screenshot of a case: before, after, or the whole case without a region. */
export type NoteSide = 'before' | 'after' | 'screen'
export type NoteShape = { kind: 'region'; points: NotePoint[] } | { kind: 'point'; point: NotePoint } | { kind: 'screen' }
export interface ScreenComment {
  id: string
  caseId: string
  side: NoteSide
  shape: NoteShape
  text: string
  createdAt: number
}
export type NumberedComment = ScreenComment & { number: number }

const clamp01 = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
export const notePoint = (x: number, y: number): NotePoint => ({ x: clamp01(x), y: clamp01(y) })

/** A comment's pin sits where the drawing started (or on the tapped point). */
export function pinOf(shape: NoteShape): NotePoint | null {
  if (shape.kind === 'region') return shape.points[0] ?? null
  if (shape.kind === 'point') return shape.point
  return null
}

/** The bounding box of a shape, normalized; a point is a zero-size box. */
export function boundsOf(shape: NoteShape): { left: number; top: number; right: number; bottom: number } | null {
  const points = shape.kind === 'region' ? shape.points : shape.kind === 'point' ? [shape.point] : []
  if (!points.length) return null
  return {
    left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
    top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y))
  }
}

/** Whether a normalized point falls inside a drawn region (even-odd rule). */
export function regionContains(points: NotePoint[], at: NotePoint): boolean {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j]
    if ((a.y > at.y) !== (b.y > at.y) && at.x < (b.x - a.x) * (at.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** SVG path of a region in a 0..100 viewBox, closed. */
export function regionPath(points: NotePoint[]): string {
  if (!points.length) return ''
  const fixed = (value: number) => Math.round(value * 10000) / 100
  return `M${points.map(point => `${fixed(point.x)} ${fixed(point.y)}`).join(' L')} Z`
}

/** Four corners from a drag's endpoints, keeping the pin at its starting corner. */
export function rectanglePoints(start: NotePoint, end: NotePoint): NotePoint[] {
  return [start, { x: end.x, y: start.y }, end, { x: start.x, y: end.y }]
}

/** A case's comments, numbered from 1 in the order they were added. */
export function caseComments(comments: ScreenComment[], caseId: string): NumberedComment[] {
  return comments.filter(comment => comment.caseId === caseId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((comment, index) => ({ ...comment, number: index + 1 }))
}

export function countsByCase(comments: ScreenComment[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const comment of comments) counts[comment.caseId] = (counts[comment.caseId] ?? 0) + 1
  return counts
}

/** "5 則意見 · 3 個畫面": comments and the cases (screens) they are on. */
export function commentSummary(comments: ScreenComment[]): { comments: number; screens: number } {
  return { comments: comments.length, screens: new Set(comments.map(comment => comment.caseId)).size }
}

export function addComment(comments: ScreenComment[], comment: ScreenComment): ScreenComment[] {
  return [...comments.filter(item => item.id !== comment.id), comment]
}
export function updateComment(comments: ScreenComment[], id: string, patch: Partial<Pick<ScreenComment, 'text'>>): ScreenComment[] {
  return comments.map(comment => comment.id === id ? { ...comment, ...patch } : comment)
}
export function removeComment(comments: ScreenComment[], id: string): ScreenComment[] {
  return comments.filter(comment => comment.id !== id)
}

/** Only well-formed comments survive a read from storage. */
export function readComments(value: unknown): ScreenComment[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(raw => {
    if (!raw || typeof raw !== 'object') return []
    const item = raw as Partial<ScreenComment>
    if (typeof item.id !== 'string' || typeof item.caseId !== 'string' || typeof item.text !== 'string' || typeof item.createdAt !== 'number') return []
    if (!['before', 'after', 'screen'].includes(item.side as string)) return []
    const shape = item.shape as NoteShape | undefined
    const point = (value: unknown): value is NotePoint => !!value && typeof (value as NotePoint).x === 'number' && typeof (value as NotePoint).y === 'number'
    if (!shape || !(shape.kind === 'screen' || (shape.kind === 'point' && point(shape.point))
      || (shape.kind === 'region' && Array.isArray(shape.points) && shape.points.length > 0 && shape.points.every(point)))) return []
    return [{ id: item.id, caseId: item.caseId, side: item.side!, shape, text: item.text, createdAt: item.createdAt }]
  })
}

export const SIDE_LABEL: Record<Exclude<NoteSide, 'screen'>, string> = { get before() { return uiText('修改前') }, get after() { return uiText('修改後') } }


/** One attached picture: a case's screenshot with its pins burned in. */
export interface NoteGroup {
  caseId: string
  title: string
  /** The screenshot the comments are drawn on; whole-screen comments join the after shot (else before). */
  side: Exclude<NoteSide, 'screen'>
  comments: NumberedComment[]
}

/**
 * Comments grouped per attached picture, in report order: one group per
 * screenshot that carries comments. Numbers stay the case's numbers, so the
 * text matches the pins on each picture. Comments whose case has left the
 * report follow as their own groups (they have no screenshot to attach).
 */
export function noteGroups(comments: ScreenComment[], cases: Array<{ id: string; title: string; hasBefore: boolean; hasAfter: boolean }>): NoteGroup[] {
  const gone = [...new Set(comments.map(comment => comment.caseId))].filter(id => !cases.some(item => item.id === id))
    .map(id => ({ id, title: msg`已不在報告中的案例 ${id}`, hasBefore: false, hasAfter: false }))
  return [...cases, ...gone].flatMap(item => {
    const numbered = caseComments(comments, item.id)
    if (!numbered.length) return []
    const screenSide: Exclude<NoteSide, 'screen'> = item.hasAfter || !item.hasBefore ? 'after' : 'before'
    return (['before', 'after'] as const).flatMap(side => {
      const list = numbered.filter(comment => (comment.side === 'screen' ? screenSide : comment.side) === side)
      return list.length ? [{ caseId: item.id, title: item.title, side, comments: list }] : []
    })
  })
}

/**
 * The plain-text block sent ahead of the user's own feedback:
 *
 *   畫面意見（5 則，3 個畫面）
 *   【調整出價 · 修改後】附圖 1
 *   1. 活動名稱徽章和後面的文字太擠…
 *   2. …
 *
 * `figures` maps a group (by index) to its attachment number; a group without
 * a picture (its upload had nothing to draw on) gets no 附圖 tag. Attachment
 * numbers are positions in the decision's attachment list, from 1.
 */
export function feedbackBlock(groups: NoteGroup[], figures: Array<number | null>): string {
  const all = groups.flatMap(group => group.comments)
  if (!all.length) return ''
  const screens = new Set(groups.map(group => group.caseId)).size
  const lines = [msg`畫面意見（${all.length} 則，${screens} 個畫面）`]
  groups.forEach((group, index) => {
    const figure = figures[index]
    lines.push(`【${group.title} · ${SIDE_LABEL[group.side]}】${figure ? msg`附圖 ${figure}` : ''}`.trimEnd())
    for (const comment of group.comments) {
      const text = comment.text.trim().replace(/\s*\n\s*/g, ' ')
      const where = comment.side === 'screen' ? uiText('整個畫面：') : ''
      lines.push(`${comment.number}. ${where}${text}`)
    }
  })
  return lines.join('\n')
}

/** The decision's feedback: the generated block first, then the user's own words. */
export function decisionFeedback(block: string, typed: string): string {
  return [block, typed.trim()].filter(Boolean).join('\n\n')
}
