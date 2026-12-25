import { wasm } from '../queue-wasm.json'
import type { CanvasAnchor, CanvasBlock, CanvasDoc, CanvasPage, CanvasSection } from './contracts/canvas'

/**
 * Where things are on a canvas (docs/review-canvas.md). A page holds one thing of
 * its own, or the sections the agent put together on it. What is commented on is
 * the thing, so it is found again wherever a later revision puts it.
 */

/** Pages the agent formed: never the id of a thing. */
export const AGENT_PAGE = 'a-'
export const sectionBlockId = (sectionId: string, block: string) => `${sectionId}/${block}`

export interface CanvasPlace { page: CanvasPage; section: CanvasSection | null; block: CanvasBlock | null }
/** What an anchor is about: a thing or a whole agent page, and its block as a page of its own calls it. */
function subjectOf({ pageId, blockId }: Pick<CanvasAnchor, 'pageId' | 'blockId'>): { id: string; block: string | null } {
  if (blockId === null) return { id: pageId, block: null }
  const at = blockId.indexOf('/')
  return at >= 0 ? { id: blockId.slice(0, at), block: blockId.slice(at + 1) }
    : pageId.startsWith(AGENT_PAGE) ? { id: blockId, block: null } : { id: pageId, block: blockId }
}
/** The thing a comment is about; a whole agent page stands for itself. */
export const subjectId = (anchor: Pick<CanvasAnchor, 'pageId' | 'blockId'>): string => subjectOf(anchor).id

/** Where this is in the doc, or null when it is gone. A block that is gone leaves its page or section. */
export function canvasPlace(doc: Pick<CanvasDoc, 'pages'>, anchor: Pick<CanvasAnchor, 'pageId' | 'blockId'>): CanvasPlace | null {
  const { id, block } = subjectOf(anchor)
  for (const page of doc.pages) {
    if (page.id === id) return { page, section: null, block: block === null ? null : page.blocks.find(entry => entry.id === block) ?? null }
    const section = page.sections?.find(entry => entry.id === id)
    if (section) return { page, section, block: block === null ? null : section.blocks.find(entry => entry.id === sectionBlockId(id, block)) ?? null }
  }
  return null
}
/** Everything the anchor names is in the doc, its block too. */
export function anchorExists(doc: Pick<CanvasDoc, 'pages'>, anchor: Pick<CanvasAnchor, 'pageId' | 'blockId'>): boolean {
  const place = canvasPlace(doc, anchor)
  return !!place && (subjectOf(anchor).block === null || !!place.block)
}
/** The same place as this doc names it. */
export const anchorAt = ({ page, section, block }: CanvasPlace, shape: CanvasAnchor['shape']): CanvasAnchor =>
  ({ pageId: page.id, blockId: block?.id ?? section?.id ?? null, shape: block ? shape : { kind: 'page' } })

/** The page with this id, or the one that holds it now. */
export const pageWith = (doc: Pick<CanvasDoc, 'pages'>, id: string): CanvasPage | null =>
  doc.pages.find(page => page.id === id) ?? doc.pages.find(page => page.sections?.some(section => section.id === id)) ?? null

// ---- pages the agent formed -------------------------------------------------------

/** A page of its own as one thing of a page with others. */
export const sectionOf = ({ id, title, result, reason, blocks, sourceCaseId }: CanvasPage): CanvasSection =>
  ({ id, title, ...(result ? { result } : {}), ...(reason ? { reason } : {}), blocks: blocks.map(block => ({ ...block, id: sectionBlockId(id, block.id) })), ...(sourceCaseId ? { sourceCaseId } : {}) })

/** A client that knows no sections reads the flat blocks, so each says which section it is and a section without any has one. */
function flatBlocks({ id, title, reason, blocks }: CanvasSection): CanvasBlock[] {
  if (!blocks.length) return [{ id, nature: 'evidence', label: title, text: reason ?? title }]
  return blocks.map((block, index) => {
    const text = [block.text, index === blocks.length - 1 ? reason : ''].filter(Boolean).join('\n')
    return { ...block, label: blocks.length > 1 && block.label ? `${title} · ${block.label}` : title, ...(text ? { text } : {}) }
  })
}
export function agentPage(id: string, title: string, sections: CanvasSection[]): CanvasPage {
  const result = (['fail', 'pass', 'not_run'] as const).find(value => sections.some(section => section.result === value))
  return { id, title, ...(result ? { result } : {}), blocks: sections.flatMap(flatBlocks), sections }
}

// ---- what changed ----------------------------------------------------------------

interface Thing { id: string; page: CanvasPage; content: string; group: string | undefined }
/** The things on a page, as they read wherever they are put. */
function things(page: CanvasPage): Thing[] {
  if (!page.sections) {
    const { id, group, sourceCaseId: _case, sections: _sections, ...content } = page
    return [{ id, page, group, content: JSON.stringify(sorted(content)) }]
  }
  return page.sections.map(({ id, sourceCaseId: _case, blocks, ...content }) => ({ id, page, group: undefined,
    content: JSON.stringify(sorted({ ...content, blocks: blocks.map(block => ({ ...block, id: block.id.slice(id.length + 1) })) })) }))
}
const sorted = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1))
const allThings = (doc: CanvasDoc | null) => new Map((doc?.pages ?? []).flatMap(things).map(thing => [thing.id, thing]))
const same = (a: Thing, b: Thing) => a.content === b.content && (a.group === undefined || b.group === undefined || a.group === b.group)

/** Things that are new or different going from `before` to `after`. */
export function changedThings(before: CanvasDoc | null, after: CanvasDoc): string[] {
  const earlier = allThings(before)
  return after.pages.flatMap(things).filter(thing => { const old = earlier.get(thing.id); return !old || !same(old, thing) }).map(thing => thing.id)
}
/**
 * Pages with something new or different, then those something was taken out of.
 * A thing that only moved changes neither page.
 */
export function changedPages(before: CanvasDoc | null, after: CanvasDoc): Array<{ id: string; title: string }> {
  const changed = new Set(changedThings(before, after)), later = allThings(after)
  const lost = (before?.pages ?? []).filter(page => things(page).some(thing => !later.has(thing.id)))
  const shorter = new Set(lost.map(page => page.id)), present = new Set(after.pages.map(page => page.id))
  return [...after.pages.filter(page => shorter.has(page.id) || things(page).some(thing => changed.has(thing.id))), ...lost.filter(page => !present.has(page.id))]
    .map(({ id, title }) => ({ id, title }))
}

// ---- looked at -------------------------------------------------------------------

/** What looking at a page marks: the page and everything on it, so a thing stays looked at wherever it goes. */
export const seenIds = (page: CanvasPage): string[] => [page.id, ...(page.sections ?? []).map(section => section.id)]
/** Marks as the pages of this doc read them: an agent page also counts as looked at when everything on it was. */
export function pageSeen(doc: Pick<CanvasDoc, 'pages'>, marks: Record<string, number>): Record<string, number> {
  const seen = { ...marks }
  for (const { id, sections } of doc.pages) {
    if (!sections?.length) continue
    // The same page key can hold different things in a later revision.
    delete seen[id]
    if (sections.every(section => marks[section.id] !== undefined)) seen[id] = Math.min(...sections.map(section => marks[section.id]))
  }
  return seen
}

// ---- words -----------------------------------------------------------------------

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim()
/** A block's words, unless they only say its title again. */
export const ownText = (title: string, text: string | undefined): string => text && normalized(text) !== normalized(title) ? text : ''

interface QueueKernel {
  memory: WebAssembly.Memory
  attachment_size(): number
  attachment_input(): number
  attachment_decode(size: number, last: boolean): number
  mention_input(size: number): number
  mentions(): number
  page_input(size: number): number
  page_identity(keyBytes: number, groupBytes: number, agent: boolean): number
  page_id(agent: boolean): number
  page_output(): number
  active(canvas: number, host: number): void
  admit(canvas: number, host: number, responder: number): number
  settlement(queued: boolean, failed: number, disabled: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
export const canvasKernel = () => new WebAssembly.Instance(compiled).exports as unknown as QueueKernel
