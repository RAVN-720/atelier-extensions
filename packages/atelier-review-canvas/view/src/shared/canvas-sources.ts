import type { CanvasNature, CanvasProposal } from './contracts/canvas'

/** Agent-authored source pages. The host copies paths before publishing immutable image references. */
export interface CanvasSourceBlock { id: string; nature: CanvasNature; label?: string; text?: string; imagePath?: string }
export interface CanvasSourcePage { id: string; title: string; reason?: string; blocks: CanvasSourceBlock[] }
export interface CanvasSourceRequest { key: string; title: string; pages: CanvasSourcePage[]; proposals?: CanvasProposal[] }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown, max: number): string | undefined => typeof value === 'string' && value.trim() && value.length <= max ? value : undefined

/** Invalid proposals are ignored only in optional workflow output; direct publication rejects them. */
export function canvasProposals(value: unknown): CanvasProposal[] | undefined {
  if (!Array.isArray(value) || value.length > 20) return undefined
  const ids = new Set<string>(), result: CanvasProposal[] = []
  for (const valueRow of value) {
    const row = object(valueRow), id = text(row.id, 120), title = text(row.title, 200)
    if (!id || ids.has(id) || !title || !Array.isArray(row.options) || row.options.length < 2 || row.options.length > 20 || (row.multiple !== undefined && typeof row.multiple !== 'boolean')) return undefined
    const optionIds = new Set<string>(), options: CanvasProposal['options'] = []
    for (const valueOption of row.options) {
      const option = object(valueOption), id = text(option.id, 120), label = text(option.label, 200)
      if (!id || optionIds.has(id) || !label) return undefined
      optionIds.add(id); options.push({ id, label })
    }
    ids.add(id); result.push({ id, title, options, ...(row.multiple ? { multiple: true } : {}) })
  }
  return result
}

/** Optional result content never refuses a workflow result. Keep order and ids; never group pages in code. */
export function storedCanvasSources(output: Record<string, unknown>): CanvasSourceRequest[] {
  const values = output.canvasSources, keys = new Set<string>(), sources: CanvasSourceRequest[] = []
  let budget = 255_900, blockCount = 0
  for (const value of (Array.isArray(values) ? values : []).slice(0, 20)) {
    const row = object(value), key = text(row.key, 120), title = text(row.title, 200)
    if (!key || key === 'test-report' || keys.has(key) || !title || !Array.isArray(row.pages)) continue
    const pageIds = new Set<string>(), pages: CanvasSourcePage[] = []
    for (const value of row.pages.slice(0, 100)) {
      const row = object(value), id = text(row.id, 120), title = text(row.title, 200), reason = text(row.reason, 4000)
      // These spellings are reserved by the immutable evidence-anchor contract.
      if (!id || id.startsWith('a-') || pageIds.has(id) || !title || !Array.isArray(row.blocks)) continue
      const blockIds = new Set<string>(), blocks: CanvasSourceBlock[] = []
      for (const value of row.blocks.slice(0, 50)) {
        const row = object(value), id = text(row.id, 120), label = text(row.label, 200), body = text(row.text, 20_000), imagePath = text(row.imagePath, 2000)
        if (!id || id.includes('/') || blockIds.has(id) || (row.nature !== 'source' && row.nature !== 'evidence') || (!body && !imagePath) || blockCount >= 1000) continue
        const block: CanvasSourceBlock = { id, nature: row.nature, ...(label ? { label } : {}), ...(body ? { text: body } : {}), ...(imagePath ? { imagePath } : {}) }
        const size = JSON.stringify(block).length + 1
        if (size > budget) continue
        budget -= size; blockCount++; blockIds.add(id); blocks.push(block)
      }
      const size = JSON.stringify({ id, title, reason, blocks: [] }).length + 1
      if (!blocks.length || size > budget) continue
      budget -= size; pageIds.add(id); pages.push({ id, title, ...(reason ? { reason } : {}), blocks })
    }
    const size = JSON.stringify({ key, title, pages: [] }).length + 1
    if (!pages.length || size > budget) continue
    budget -= size
    const proposals = canvasProposals(row.proposals), proposalSize = JSON.stringify(proposals ?? []).length
    const includeProposals = proposals?.length && proposalSize <= budget
    if (includeProposals) budget -= proposalSize
    keys.add(key); sources.push({ key, title, pages, ...(includeProposals ? { proposals } : {}) })
  }
  return sources
}
