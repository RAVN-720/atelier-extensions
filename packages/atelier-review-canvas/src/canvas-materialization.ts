import type { CanvasMaterializer } from '@atelier-main/canvas-materializer'
import type { TestReportCase, TestReportShot, TestReportSide } from '@atelier-shared/stage-review-content'
import { canvasKernel } from './host'
import { agentPage, sectionBlockId, sectionOf } from '../view/src/shared/canvas-doc'
import type { CanvasBlock, CanvasImage, CanvasPage, CanvasSection } from '../view/src/shared/contracts/canvas'

/** Give other daemon work an event-loop turn between disk-backed picture copies. */
const PICTURE_PAUSE_MS = 50
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
type Sources = Record<string, string>

// Keep only the current identity while the host calculates its digest.
function pageIds(items: readonly { key?: string; group?: string; title: string }[], digest: (value: string) => string, agent: boolean) {
  if (!items.length) return []
  const kernel = canvasKernel()
  const output = (length: number) => Buffer.from(kernel.memory.buffer, kernel.page_output(), length).toString()
  return items.map(item => {
    const key = item.key ?? '', group = agent ? '' : item.group ?? ''
    const keyBytes = Buffer.byteLength(key), groupBytes = Buffer.byteLength(group)
    const length = keyBytes + groupBytes + Buffer.byteLength(item.title)
    const ptr = kernel.page_input(length)
    const buffer = Buffer.from(kernel.memory.buffer, ptr, length)
    buffer.write(key)
    buffer.write(group, keyBytes)
    buffer.write(item.title, keyBytes + groupBytes)
    const hash = digest(output(kernel.page_identity(keyBytes, groupBytes, agent)))
    const size = Buffer.byteLength(hash)
    const hashPtr = kernel.page_input(size)
    Buffer.from(kernel.memory.buffer, hashPtr, size).write(hash)
    return output(kernel.page_id(agent))
  })
}

const report: CanvasMaterializer['report'] = async ({ report, previous, digest, copyPicture }) => {
  const kept = new Map<string, { source: string; image: CanvasImage }>()
  if (previous) {
    const { sources } = previous
    for (const page of previous.doc.pages) for (const block of page.blocks) {
      const at = page.sections ? block.id : sectionBlockId(page.id, block.id)
      if (block.image) kept.set(at, { source: sources[at], image: block.image })
    }
  }
  const sources: Sources = {}
  let copyMs = 0
  const picture = async (at: string, shot: TestReportShot): Promise<CanvasImage | null> => {
    sources[at] = shot.path
    const earlier = kept.get(at)
    if (earlier?.source === shot.path) return earlier.image
    // On a busy host a copy takes longer, so the rest does too: never more than half of the event loop.
    await pause(Math.max(PICTURE_PAUSE_MS, copyMs))
    const started = performance.now()
    try { return copyPicture(shot) } catch { return null }
    finally { copyMs = performance.now() - started }
  }
  const block = async (pageId: string, id: 'before' | 'after', label: string, side: TestReportSide): Promise<CanvasBlock> => {
    const image = side.shot ? await picture(sectionBlockId(pageId, id), side.shot) : null
    return { id, nature: 'evidence', label, ...(side.text ? { text: side.text } : {}), ...(side.provenance ? { provenance: side.provenance } : {}), ...(image ? { image } : {}) }
  }
  // Ids follow the order the stage listed its cases in: the display order moves with their results.
  const rank = new Map((report.producerOrder ?? []).map((id, index) => [id, index]))
  const listed = [...report.cases].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size))
  const ids = pageIds(listed, digest, false), idOf = new Map(listed.map((item, index) => [item, ids[index]]))
  // One thing of the report, as a page of its own; also what a section is made of, whoever it shares a page with.
  const ownPage = async (item: TestReportCase): Promise<CanvasPage> => {
    const id = idOf.get(item)!
    return { id, title: item.title, group: item.group, result: item.result, ...(item.reason ? { reason: item.reason } : {}),
      blocks: [...(item.before ? [await block(id, 'before', '修改前', item.before)] : []), ...(item.after ? [await block(id, 'after', '修改後', item.after)] : [])],
      sourceCaseId: item.id }
  }
  const pages: CanvasPage[] = [], byId = new Map(report.cases.map(item => [item.id, item])), grouped = new Set(report.pages?.flatMap(page => page.items))
  const agentIds = pageIds(report.pages ?? [], digest, true)
  for (const [index, { title, items }] of (report.pages ?? []).entries()) {
    const sections: CanvasSection[] = []
    for (const item of items) sections.push(sectionOf(await ownPage(byId.get(item)!)))
    pages.push(agentPage(agentIds[index], title, sections))
  }
  for (const item of report.cases) if (!grouped.has(item.id)) pages.push(await ownPage(item))
  return { sources, doc: { pages, ...(report.previewUrl ? { previewUrl: report.previewUrl } : {}), ...(report.testedSha ? { testedSha: report.testedSha } : {}),
    ...(report.completedAt ? { completedAt: report.completedAt } : {}) } }
}

const source: CanvasMaterializer['source'] = async ({ source, copyPicture }) => {
  const pages: CanvasPage[] = []
  let copyMs = 0
  for (const page of source.pages) {
    const blocks: CanvasPage['blocks'] = []
    for (const { imagePath, ...block } of page.blocks) {
      if (!imagePath) { blocks.push(block); continue }
      // Same duty cycle as report pictures: clients get an event-loop turn between copies.
      await pause(Math.max(PICTURE_PAUSE_MS, copyMs))
      const started = performance.now()
      const image = copyPicture(imagePath)
      copyMs = performance.now() - started
      if (!image) throw Error('Source canvas image is not a supported picture')
      blocks.push({ ...block, image })
    }
    pages.push({ id: page.id, title: page.title, ...(page.reason ? { reason: page.reason } : {}), blocks })
  }
  return { pages, ...(source.proposals?.length ? { proposals: source.proposals } : {}) }
}

export const canvasMaterializer: CanvasMaterializer = { report, source }
