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

// The host stores and clears drafts. Canvas only adopts existing comments.
export interface ScreenCommentsApi {
  comments: ScreenComment[]
  current(): ScreenComment[]
  remove(id: string): void
  clear(sent: Array<Pick<ScreenComment, 'id' | 'text'>>): void
}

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

/** One attached picture: a case's screenshot with its pins burned in. */
export interface NoteGroup {
  caseId: string
  title: string
  /** The screenshot the comments are drawn on; whole-screen comments join the after shot (else before). */
  side: Exclude<NoteSide, 'screen'>
  comments: NumberedComment[]
}
