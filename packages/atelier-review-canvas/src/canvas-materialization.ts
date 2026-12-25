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
function pageIds(items: readonly { key?: string; group?: string; title: string }[], digest: (value: string) => string, agent: boolean, order?: Uint32Array, planner?: ReturnType<typeof canvasKernel>) {
  if (!items.length) return []
  const kernel = planner ?? canvasKernel()
  const output = (length: number) => Buffer.from(kernel.memory.buffer, kernel.page_output(), length).toString()
  const ids = new Array<string>(items.length)
  for (let i = 0; i < items.length; i++) {
    const index = order ? order[i] : i
    const item = items[index]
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
    ids[index] = output(kernel.page_id(agent))
  }
  return ids
}

// Intern ids only while constructing the plan. No index maps or Wasm memory
// need to stay alive across asynchronous image copies.
type Report = Parameters<CanvasMaterializer['report']>[0]['report']
function reportPlan(report: Report, digest: (value: string) => string) {
  const { cases } = report, producerOrder = report.producerOrder ?? [], pages = report.pages ?? []
  const kernel = canvasKernel()
  const words = producerOrder.length + cases.length + pages.reduce((sum, page) => sum + page.items.length, 0)
  const ptr = kernel.order_input(words)
  const input = new Uint32Array(kernel.memory.buffer, ptr, words)
  const keys = new Map<string, number>()
  let pos = 0
  const write = (id: string) => {
    let key = keys.get(id)
    if (key === undefined) { key = keys.size; keys.set(id, key) }
    input[pos++] = key
  }
  for (const id of producerOrder) write(id)
  for (const item of cases) write(item.id)
  for (const page of pages) for (const id of page.items) write(id)
  const size = kernel.order_plan(producerOrder.length, cases.length, keys.size)
  // Later identity writes can grow the same memory. Detach before hashing.
  const plan = new Uint32Array(kernel.memory.buffer, kernel.order_output(), size).slice()
  const ids = pageIds(cases, digest, false, plan.subarray(1, cases.length + 1), kernel)
  if (plan[0]) {
    // Preserve last-id semantics when the exact same object occurs twice.
    const aliases = new Map<TestReportCase, string>()
    cases.forEach((item, i) => aliases.set(item, ids[i]))
    cases.forEach((item, i) => { ids[i] = aliases.get(item)! })
  }
  return { ids, plan: plan.slice(1 + cases.length) }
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
  const { plan, ids } = reportPlan(report, digest)
  let cursor = 0
  const ownPage = async (index: number): Promise<CanvasPage> => {
    const item = report.cases[index], id = ids[index]
    return { id, title: item.title, group: item.group, result: item.result, ...(item.reason ? { reason: item.reason } : {}),
      blocks: [...(item.before ? [await block(id, 'before', '修改前', item.before)] : []), ...(item.after ? [await block(id, 'after', '修改後', item.after)] : [])],
      sourceCaseId: item.id }
  }
  const pages: CanvasPage[] = []
  const agentIds = pageIds(report.pages ?? [], digest, true)
  for (const [index, { title, items }] of (report.pages ?? []).entries()) {
    const sections: CanvasSection[] = []
    for (let i = 0; i < items.length; i++) sections.push(sectionOf(await ownPage(plan[cursor++])))
    pages.push(agentPage(agentIds[index], title, sections))
  }
  while (cursor < plan.length) pages.push(await ownPage(plan[cursor++]))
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
