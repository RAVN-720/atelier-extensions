/** Stable page ids of a canvas (docs/review-canvas.md): the same case keeps its page in every later round. */
import { AGENT_PAGE } from './canvas-doc'

export interface CanvasPageSource { group: string; title: string; key?: string }

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim()

/** One id per case, in order. The hash is injected so the rule stays free of any platform. */
export const canvasPageIds = (cases: readonly CanvasPageSource[], sha256: (value: string) => string): string[] =>
  numbered(cases.map(item => normalized(item.key ?? '') || `${normalized(item.group)}\0${normalized(item.title)}`), 'p-', sha256)

/** One id per page the agent formed, in its order: from its key, else its title. */
export const agentPageIds = (pages: ReadonlyArray<{ title: string; key?: string }>, sha256: (value: string) => string): string[] =>
  numbered(pages.map(page => normalized(page.key ?? '') || normalized(page.title)), AGENT_PAGE, sha256)

function numbered(identities: string[], prefix: string, sha256: (value: string) => string): string[] {
  const seen = new Map<string, number>()
  return identities.map(identity => {
    const id = `${prefix}${sha256(identity).slice(0, 12)}`, count = (seen.get(id) ?? 0) + 1
    seen.set(id, count)
    return count === 1 ? id : `${id}-${count}`
  })
}
