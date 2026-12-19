import { useSyncExternalStore } from 'react'
import type { CanvasAnchor, CanvasDetail, CanvasThread } from '../../../../shared/contracts/canvas'
import type { Placement } from './comment-anchors'
import type { PageEdits } from './page-edits'

/**
 * What the page's feedback controls show (docs/page-blocks.md, Comments and Text edits): the popover over a sentence,
 * a selection, a block or a comment, the field being edited, the comment list. Outside React so the page bar,
 * the blocks and the layer share it; one per page, like its edits.
 */

/** Where a popover points, in the page's own coordinates: the target's left, top and bottom. */
export interface Box { x: number; top: number; bottom: number }
export type Pop = { surface: 'page' | 'full' } & (
  /** 告訴 agent about these words (`range`: offsets in the field's words) or about a block or the page. */
  /** `caret`: where a click left the caret, where 編輯 puts it (a selection stays selected instead). */
  /** `rev`: the revision the words were taken from, which the comment is made on. */
  | { kind: 'ask'; anchor: CanvasAnchor; what: 'sentence' | 'selection' | 'block' | 'page'; path: string | null; range: [number, number] | null; caret: number | null; rev: number; at: Box }
  /** Open comments: those under the words clicked, a block's, or one picked from the list. */
  | { kind: 'threads'; ids: string[]; at: Box })

export const BLOCKS_PAGE = 'blocks'

export class PageFeedback {
  pop: Pop | null = null
  /** The field being edited, and the words to select when it opens (offsets in its words). */
  editing: { path: string; select: [number, number] | null; surface: 'page' | 'full' } | null = null
  listOpen = false
  /** Where each open comment sits on the page now (worked out after every render). */
  placements = new Map<string, Placement>()
  /** Words typed for the agent and not sent yet, by where they go: they outlive the popover. */
  private readonly typed = new Map<string, string>()
  version = 0
  private readonly listeners = new Set<() => void>()
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getVersion = () => this.version
  private changed() { this.version++; for (const listener of [...this.listeners]) listener() }
  set(patch: Partial<Pick<PageFeedback, 'pop' | 'editing' | 'listOpen'>>) { Object.assign(this, patch); this.changed() }
  place(next: Map<string, Placement>) {
    const same = next.size === this.placements.size && [...next].every(([id, placed]) => JSON.stringify(this.placements.get(id)) === JSON.stringify(placed))
    if (same) return
    this.placements = next
    this.changed()
  }
  draft(key: string) { return this.typed.get(key) ?? '' }
  type(key: string, value: string) { if (value) this.typed.set(key, value); else this.typed.delete(key); this.changed() }
}

const byPage = new WeakMap<PageEdits, PageFeedback>()
export function pageFeedback(edits: PageEdits): PageFeedback {
  let feedback = byPage.get(edits)
  if (!feedback) { feedback = new PageFeedback(); byPage.set(edits, feedback) }
  return feedback
}
/** The page's feedback state, re-rendering on its changes and on the edits'. */
export function useFeedback(edits: PageEdits): PageFeedback {
  const feedback = pageFeedback(edits)
  useSyncExternalStore(feedback.subscribe, feedback.getVersion)
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  return feedback
}

/** Where typed words for an anchor are kept. */
export const anchorKey = (anchor: CanvasAnchor) => JSON.stringify([anchor.blockId, anchor.shape.kind === 'text' ? [anchor.shape.quote, anchor.shape.prefix] : null])
/** The open comments, oldest first; one marked 已解決 here leaves at once. */
export const openThreads = (detail: CanvasDetail, edits: PageEdits): CanvasThread[] =>
  detail.threads.filter(thread => thread.anchor.pageId === BLOCKS_PAGE && !edits.resolved(thread.id)).sort((a, b) => a.number - b.number)
/** The block a comment shows at: its words' block, or the block it is on; null for the page or words that are gone. */
export const placedBlock = (placed: Placement | undefined): string | null => placed?.kind === 'block' ? placed.block : placed?.kind === 'text' ? placed.block : null
