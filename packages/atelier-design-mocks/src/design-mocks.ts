import { wasm } from './budget-wasm.json'
import { createHash } from 'node:crypto'
import type {
  DesignMockImage, DesignMockImageSize, DesignMockList, DesignMockMime, DesignMockPage, DesignMockView, DesignProposalOutcome
} from '@atelier-shared/contracts/design-mocks'
import type { AskUserResponseValues as ResponseValues } from '@atelier-shared/contracts/interactions'
import type { StageAttemptCapability } from '@atelier-shared/contracts/stage-capability'
import type { ProposeDesignInput, ProposeDesignResult } from '@atelier-main/design-mock-feature'
import type { DesignMockHost, MockRow } from './host'

// Rules: the host's docs/design-mocks.md. One current image per page; superseded versions are deleted.
interface Budget {
  memory: WebAssembly.Memory
  decode_chunk(carry: number, length: number): number
  input_ptr(): number
  input_limit(): number
  count_digits(digits: number, length: number): number
  image_size(digits: number): number
  image_limit(): number
  preview_limit(): number
  next_count(total: number, length: number): number
  capacity(current: number, adding: number): number
  dimensions(width: number, height: number): number
  encoded(bytes: number): number
  share(total: number, count: number): number
  cacheable(bytes: number): number
  preview_capacity(count: number): number
  resize_step(preview: boolean, index: number): number
  detach(length: number, allocation: number): number
  field(missing: boolean, isText: boolean, optional: boolean, length: number, limit: number, control: boolean): number
}
const budget = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports as unknown as Budget
const MAX_IMAGE_BYTES = budget.image_limit()
const PREVIEW_BYTES = budget.preview_limit()
const sizes = (preview: boolean) => Array.from({ length: 4 }, (_, i) => budget.resize_step(preview, i)).filter(Boolean)
const MIMES: readonly DesignMockMime[] = ['image/png', 'image/jpeg', 'image/webp']
export const DESIGN_REVISE = 'revise'
export const DESIGN_APPROVE = 'approve'
export const DESIGN_FEEDBACK_FIELD = 'design_feedback'

interface ProposalPage { page: string; field: string; single: boolean }

const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
/** Field ids carry the page name so stored answers stay readable in later prompts. */
const pageField = (page: string) => `page:${page.replace(/\s+/g, '_')}`
// Node ignores whitespace and other non-alphabet bytes. On large requests
// preflight low UTF-16 bytes in fixed chunks before reserving output space.
const chunk = Buffer.from(budget.memory.buffer, budget.input_ptr(), budget.input_limit())
function decodeBase64(data: string) {
  if (data.length <= budget.encoded(MAX_IMAGE_BYTES)) return Buffer.from(data, 'base64')
  let digits = 0
  try {
    for (let i = 0; i < data.length && digits >= 0; i += chunk.length) {
      const n = chunk.write(data.slice(i, i + chunk.length), 'latin1')
      digits = budget.count_digits(digits, n)
    }
    const size = budget.image_size(digits)
    if (!size) return Buffer.alloc(0)
    const bytes = Buffer.allocUnsafe(size)
    let at = 0, carry = 0
    for (let i = 0; i < data.length && at < size; i += chunk.length) {
      const n = chunk.write(data.slice(i, i + chunk.length), 'latin1')
      const result = budget.decode_chunk(carry, n)
      carry = result & 0xffff
      at += chunk.copy(bytes, at, 0, result >>> 16)
    }
    return at === size ? bytes : Buffer.alloc(0)
  } finally {
    chunk.fill(0)
  }
}

interface PreparedImage { label: string | null; caption: string | null; sourcePath: string | null; bytes: Buffer; sha256: string; mime: DesignMockMime; width: number; height: number }
interface PreparedPage { page: string; field: string; images: PreparedImage[] }

export function createDesignMockService(host: DesignMockHost) {
  const { ValidationError } = host

  function text(value: unknown, what: string, max: number, optional = false): string | null {
    const trimmed = typeof value === 'string' ? value.trim() : ''
    switch (budget.field(value == null, typeof value === 'string', optional, trimmed.length, max, trimmed.length <= max && /[\u0000-\u001f\u007f]/.test(trimmed))) {
      case 0: return null
      case 1: throw new ValidationError(`設計稿缺少${what}。`)
      case 3: return trimmed
      default: throw new ValidationError(`設計稿的${what}無效（最多 ${max} 字，不可含控制字元）。`)
    }
  }

  function prepareImage(raw: unknown, what: string): PreparedImage {
    if (!raw || typeof raw !== 'object') throw new ValidationError(`${what}格式無效。`)
    const input = raw as Record<string, unknown>
    if (typeof input.dataBase64 !== 'string' || !input.dataBase64) throw new ValidationError(`${what}沒有圖片內容；請用 helper 的 path 欄位指定檔案。`)
    const bytes = decodeBase64(input.dataBase64)
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new ValidationError(`${what}超過 10 MB 或是空的。`)
    const image = host.decodeImage(bytes)
    if (!image || !MIMES.includes(image.mime as DesignMockMime) || !budget.dimensions(image.width, image.height)) {
      throw new ValidationError(`${what}只接受 PNG、JPEG 或 WebP 圖片。`)
    }
    return {
      label: text(input.label, '版本標籤', 12, true), caption: text(input.caption, '說明', 300, true),
      sourcePath: typeof input.path === 'string' && input.path.length <= 4096 ? input.path : null,
      bytes, sha256: digest(bytes), mime: image.mime as DesignMockMime, width: image.width, height: image.height
    }
  }

  function preparePages(input: { page?: unknown; images?: unknown; pages?: unknown }): PreparedPage[] {
    const raw = Array.isArray(input.pages) ? input.pages : [{ page: input.page, images: input.images }]
    if (!budget.next_count(0, raw.length)) throw new ValidationError('一次提案需要 1 到 8 個頁面。')
    // Reject excess options before allocating or decoding any image.
    let total = 0
    for (const entry of raw) {
      const images = entry?.images
      if (!Array.isArray(images) || !images.length) continue
      total = budget.next_count(total, images.length)
      if (!total) throw new ValidationError('一次提案最多 8 張圖。')
    }
    const pages = raw.map((entry: unknown): PreparedPage => {
      const value = (entry ?? {}) as Record<string, unknown>
      const page = text(value.page, '頁面名稱', 40)!
      if (!Array.isArray(value.images) || !value.images.length) throw new ValidationError(`「${page}」沒有圖片。`)
      const images = value.images.map((image: unknown, index: number) => prepareImage(image, `「${page}」第 ${index + 1} 張圖`))
      if (images.length > 1) {
        const labels = images.map(image => image.label)
        if (labels.some(label => !label) || new Set(labels).size !== labels.length) throw new ValidationError(`「${page}」有多張圖時，每張都要有不重複的 label（A、B、C…）。`)
        if (labels.some(label => label === DESIGN_REVISE || label === DESIGN_APPROVE)) throw new ValidationError('label 不能用 revise 或 approve。')
      }
      return { page, field: pageField(page), images }
    })
    if (new Set(pages.map(page => page.field)).size !== pages.length) throw new ValidationError('同一次提案的頁面名稱不能重複。')
    return pages
  }

  /** The form shows every option; large sets are embedded as smaller copies (originals stay in the store). */
  async function formImages(pages: PreparedPage[]): Promise<Map<PreparedImage, { mime: string; bytes: Buffer }>> {
    const images = pages.flatMap(page => page.images)
    const result = new Map(images.map(image => [image, { mime: image.mime as string, bytes: image.bytes }]))
    const requiredShare = () => {
      let total = 0
      for (const value of result.values()) total += budget.encoded(value.bytes.length)
      return budget.share(total, images.length)
    }
    const share = requiredShare()
    if (!share) return result
    for (const image of images) {
      if (image.bytes.length <= share) continue
      const smaller = await host.shrinkImage(image.bytes, { maxBytes: share, sizes: sizes(false), mimes: MIMES })
      if (smaller) result.set(image, smaller)
    }
    if (requiredShare()) throw new ValidationError('設計稿圖片太大，表單放不下；請縮小圖片或分成幾次提出。')
    return result
  }

  function buildForm(pages: PreparedPage[], embedded: Map<PreparedImage, { mime: string; bytes: Buffer }>, question: string | null) {
    const single = pages.length === 1 && pages[0].images.length === 1
    const names = pages.map(page => page.page).join('、')
    const title = question ?? (single ? `核准「${names}」的設計稿？` : `選擇「${names}」的設計稿`)
    const fieldsets = pages.map(page => {
      const options = page.images.map(image => {
        const value = page.images.length === 1 ? DESIGN_APPROVE : image.label!
        const shown = page.images.length === 1 ? '核准' : image.label!
        const source = embedded.get(image)!
        const alt = `${page.page}${image.label ? ` ${image.label}` : ''}`
        return `<div class="design-option"><img src="data:${source.mime};base64,${source.bytes.toString('base64')}" alt="${escapeHtml(alt)}">`
          + `<label><input type="radio" name="${escapeHtml(page.field)}" value="${escapeHtml(value)}" required> ${escapeHtml(shown)}${image.caption ? `｜${escapeHtml(image.caption)}` : ''}</label></div>`
      }).join('')
      const revise = page.images.length === 1 ? '需要修改' : '都不要，需要修改'
      return `<fieldset id="${escapeHtml(page.field)}"><legend>${escapeHtml(page.page)}</legend>${options}`
        + `<label><input type="radio" name="${escapeHtml(page.field)}" value="${DESIGN_REVISE}"> ${revise}</label></fieldset>`
    }).join('')
    return {
      title: title.slice(0, 160),
      ariaLabel: `${names} 設計稿`.slice(0, 200),
      html: `<form>${fieldsets}<label for="${DESIGN_FEEDBACK_FIELD}">修改意見</label><textarea id="${DESIGN_FEEDBACK_FIELD}"></textarea></form>`,
      css: 'form{display:grid;gap:16px}fieldset{border:0;padding:0;display:grid;gap:12px}.design-option{display:grid;gap:6px}.design-option img{max-width:100%;height:auto}'
    }
  }

  const ids = (rows: MockRow[]) => rows.map(row => row.id)

  function assertCapacity(taskId: string, adding: number): void {
    const count = host.countMocks(taskId)
    if (!budget.capacity(count, adding)) throw new ValidationError(`這張任務已有 ${count} 張設計稿；請先移除不再需要的頁面。`)
  }

  /** Open proposals that offer options for any of these pages lose all their options and their form. */
  function dropOpenProposals(taskId: string, pages: string[], except: string | null): void {
    if (!pages.length) return
    const open = host.mocks({ taskId, status: 'candidate', page: pages })
    for (const proposalId of new Set(open.map(row => row.proposal_id).filter((id): id is string => !!id && id !== except))) {
      host.deleteMocks(taskId, ids(host.mocks({ taskId, proposalId, status: 'candidate' })))
      host.cancelInteraction(proposalId)
    }
    // Candidates without a proposal never exist; this keeps a damaged row from lingering.
    host.deleteMocks(taskId, ids(open.filter(row => !row.proposal_id)))
  }

  function proposalPages(proposalId: string): ProposalPage[] {
    const pages = host.proposal(proposalId)
    return Array.isArray(pages) ? pages.filter((entry): entry is ProposalPage => !!entry && typeof entry.page === 'string' && typeof entry.field === 'string') : []
  }

  /** The user's answer: the chosen image becomes its page's current version; every other version of that page goes. Idempotent. */
  function applyAnswer(taskId: string, proposalId: string, response: ResponseValues): boolean {
    const candidates = host.mocks({ taskId, proposalId, status: 'candidate' })
    if (!candidates.length) return false
    const now = Date.now()
    for (const page of new Set(candidates.map(row => row.page))) {
      const options = candidates.filter(row => row.page === page)
      const field = proposalPages(proposalId).find(entry => entry.page === page)?.field ?? pageField(page)
      const value = response[field]
      const chosen = options.length === 1 && value === DESIGN_APPROVE ? options[0] : options.find(row => row.label != null && row.label === value)
      if (chosen) {
        host.deleteMocks(taskId, ids([...host.mocks({ taskId, page, status: 'current' }), ...options.filter(row => row !== chosen)]))
        host.promoteMock(taskId, chosen.id, now)
      } else {
        host.deleteMocks(taskId, ids(options))
      }
    }
    return true
  }

  /** Settles candidates whose form was answered or withdrawn. Every read and every form change runs it. */
  function reconcile(taskId: string): boolean {
    if (!host.ready()) return false
    return host.transaction(() => {
      let changed = false
      const proposals = new Set(host.mocks({ taskId, status: 'candidate' }).map(row => row.proposal_id))
      for (const proposalId of proposals) {
        const form = proposalId ? host.interaction(proposalId) : undefined
        if (form?.status === 'pending') continue
        if (form?.status === 'answered' && form.response) changed = applyAnswer(taskId, form.id, form.response) || changed
        else {
          host.deleteMocks(taskId, ids(host.mocks({ taskId, status: 'candidate', proposalId })))
          changed = true
        }
      }
      return changed
    })
  }

  /** The agent's view of an answered proposal: which image each page now uses, or that the user wants changes. */
  function designProposalOutcome(proposalId: string, response: ResponseValues): DesignProposalOutcome[] {
    const raw = response[DESIGN_FEEDBACK_FIELD]
    const feedback = typeof raw === 'string' && raw.trim() ? raw.trim() : null
    return proposalPages(proposalId).map(({ page, field }) => {
      const value = response[field]
      if (typeof value !== 'string' || value === DESIGN_REVISE) return { page, decision: 'revise', label: null, path: null, feedback }
      const chosen = host.mocks({ proposalId, page, status: 'current' })[0]
      return { page, decision: 'chosen', label: value === DESIGN_APPROVE ? chosen?.label ?? null : value, path: chosen?.path ?? null, feedback }
    })
  }

  /** Copies the images, records them as candidates and opens the choice form (same key semantics as other forms). */
  async function proposeDesign(input: ProposeDesignInput): Promise<ProposeDesignResult> {
    if (!input || typeof input !== 'object') throw new ValidationError('設計稿提案格式無效。')
    const pages = preparePages(input)
    const question = text(input.question, '問題', 160, true)
    const form = buildForm(pages, await formImages(pages), question)
    const capability = { taskId: input.taskId, visitId: input.visitId, recordId: input.recordId, token: input.token }
    const result = host.transaction((): ProposeDesignResult => {
      const row = host.openProposalForm({ taskId: input.taskId, nodeId: input.nodeId, arrivedAt: input.arrivedAt, capability, key: input.key, ...form })
      if (row.status === 'answered') {
        applyAnswer(input.taskId, row.id, row.response ?? {})
        return { id: row.id, status: 'answered', response: row.response, outcome: designProposalOutcome(row.id, row.response ?? {}) }
      }
      if (row.status !== 'pending') return { id: row.id, status: row.status as ProposeDesignResult['status'], response: null }
      const now = Date.now()
      const existing = host.mocks({ proposalId: row.id, status: 'candidate' })
      const signature = (items: Array<{ page: string; label: string | null; caption: string | null; sha256: string }>) =>
        JSON.stringify(items.map(item => [item.page, item.label, item.caption, item.sha256]).sort())
      const wanted = pages.flatMap(page => page.images.map(image => ({ ...image, page: page.page })))
      if (signature(existing) !== signature(wanted)) {
        host.deleteMocks(input.taskId, ids(existing))
        dropOpenProposals(input.taskId, pages.map(page => page.page), row.id)
        assertCapacity(input.taskId, wanted.length)
        for (const page of pages) for (const image of page.images) {
          host.insertMock({
            taskId: input.taskId, page: page.page, label: image.label, caption: image.caption, sourcePath: image.sourcePath, bytes: image.bytes,
            mime: image.mime, width: image.width, height: image.height, status: 'candidate',
            proposalId: row.id, requestKey: row.requestKey, nodeId: input.nodeId, visitId: input.visitId, now
          })
        }
      }
      const map: ProposalPage[] = pages.map(page => ({ page: page.page, field: page.field, single: page.images.length === 1 }))
      host.saveProposal({ id: row.id, taskId: input.taskId, pages: map, now })
      return { id: row.id, status: 'pending', response: null }
    })
    host.changed(input.taskId)
    return result
  }

  /** Approval that came another way (an approved prototype the user attached): the image becomes the page's current version now. */
  function setDesignMock(input: StageAttemptCapability & { page: string; image: unknown }): { id: string; page: string; path: string } {
    if (!input || typeof input !== 'object') throw new ValidationError('設計稿格式無效。')
    const page = text(input.page, '頁面名稱', 40)!
    const image = prepareImage(input.image, `「${page}」的圖`)
    const result = host.transaction(() => {
      const visit = host.stageOwner(capabilityOf(input))
      dropOpenProposals(input.taskId, [page], null)
      host.deleteMocks(input.taskId, ids(host.mocks({ taskId: input.taskId, page, status: 'current' })))
      assertCapacity(input.taskId, 1)
      const stored = host.insertMock({
        taskId: input.taskId, page, label: null, caption: image.caption, sourcePath: image.sourcePath, bytes: image.bytes,
        mime: image.mime, width: image.width, height: image.height, status: 'current',
        proposalId: null, requestKey: null, nodeId: visit.nodeId, visitId: visit.visitId, now: Date.now()
      })
      return { id: stored.id, page, path: stored.path }
    })
    host.changed(input.taskId)
    return result
  }

  /** A page that no longer exists: its current version and any open options go. */
  function removeDesignPage(input: StageAttemptCapability & { page: string }): { removed: number } {
    if (!input || typeof input !== 'object') throw new ValidationError('設計稿格式無效。')
    const page = text(input.page, '頁面名稱', 40)!
    const removed = host.transaction(() => {
      host.stageOwner(capabilityOf(input))
      const before = host.mocks({ taskId: input.taskId, page }).length
      dropOpenProposals(input.taskId, [page], null)
      host.deleteMocks(input.taskId, ids(host.mocks({ taskId: input.taskId, page })))
      return before
    })
    host.changed(input.taskId)
    return { removed }
  }

  function view(row: MockRow): DesignMockView {
    return {
      id: row.id, page: row.page, label: row.label, caption: row.caption, status: row.status, proposalId: row.proposal_id,
      mimeType: row.mime, width: row.width, height: row.height, bytes: row.bytes, sha256: row.sha256, createdAt: row.created_at, updatedAt: row.updated_at
    }
  }

  function taskRows(taskId: string): MockRow[] {
    if (!host.ready()) return []
    if (reconcile(taskId)) host.changed(taskId)
    return host.mocks({ taskId })
  }

  function listDesignMocks(input: { taskId: string }): DesignMockList {
    const taskId = text(input?.taskId, '任務', 160)!
    const all = taskRows(taskId)
    const pages: DesignMockPage[] = []
    for (const row of all) {
      let page = pages.find(entry => entry.page === row.page)
      if (!page) pages.push(page = { page: row.page, current: null, candidates: [] })
      if (row.status === 'current') page.current = view(row)
      else page.candidates.push(view(row))
    }
    for (const page of pages) page.candidates.sort((a, b) => (a.label ?? '').localeCompare(b.label ?? '') || a.createdAt - b.createdAt)
    const revision = digest(JSON.stringify(all.map(row => [row.id, row.status, row.sha256, row.label, row.caption, row.updated_at])))
    return { taskId, pages, revision }
  }

  type Preview = { result: Promise<{ mime: string; bytes: Buffer } | null>; fallback?: Buffer }
  const previews = new Map<string, Preview>()

  async function readDesignMockImage(input: { taskId: string; mockId: string; size?: DesignMockImageSize }): Promise<DesignMockImage> {
    const taskId = text(input?.taskId, '任務', 160)!, mockId = text(input?.mockId, '設計稿', 160)!
    const size: DesignMockImageSize = input.size === 'preview' ? 'preview' : 'full'
    const row = host.ready() ? host.mocks({ id: mockId, taskId })[0] : undefined
    if (!row) throw new ValidationError('這張設計稿已被取代或移除。')
    let bytes = host.readMockFile(taskId, row.id)
    if (!bytes) throw new ValidationError('設計稿檔案已遺失。')
    if (digest(bytes) !== row.sha256) throw new ValidationError('設計稿檔案內容已變更。')
    if (size === 'preview' && bytes.length > PREVIEW_BYTES) {
      let pending = previews.get(row.sha256)
      if (!pending) {
        const result = host.shrinkImage(bytes, { maxBytes: PREVIEW_BYTES, sizes: sizes(true), mimes: MIMES }).then(preview => {
          // A small view into a large allocation must not pin its parent.
          if (!preview || !budget.detach(preview.bytes.length, preview.bytes.buffer.byteLength)) return preview
          return { mime: preview.mime, bytes: Buffer.from(preview.bytes) }
        }).catch(() => null)
        pending = { result }
        previews.set(row.sha256, pending)
        if (!budget.preview_capacity(previews.size)) previews.delete(previews.keys().next().value!)
      } else {
        // Each reader verifies its own file first. Keep at most one additional
        // fallback distinct from the host shrinker's possibly mutable input.
        if (pending.fallback?.equals(bytes)) bytes = pending.fallback
        else pending.fallback = bytes
      }
      const preview = await pending.result
      delete pending.fallback
      if ((!preview || !budget.cacheable(preview.bytes.length)) && previews.get(row.sha256) === pending) previews.delete(row.sha256)
      if (preview) return { id: row.id, sha256: row.sha256, size, mimeType: preview.mime, dataBase64: preview.bytes.toString('base64') }
    }
    return { id: row.id, sha256: row.sha256, size, mimeType: row.mime, dataBase64: bytes.toString('base64') }
  }

  /** Stage prompt block: the approved version of each page, and proposals still waiting for the user. */
  function designMocksPrompt(taskId: string): string | null {
    const all = taskRows(taskId)
    if (!all.length) return null
    const current = all.filter(row => row.status === 'current')
    const open = all.filter(row => row.status === 'candidate')
    return [
      current.length ? 'Design mocks the user approved for this task (one current version per page; build to them; to change a page, propose its new version with design-propose):' : null,
      ...current.map(row => `- ${row.page}: ${row.path}${row.caption ? ` — ${row.caption}` : ''}`),
      open.length ? `Design proposals still waiting for the user's pick: ${[...new Set(open.map(row => row.page))].map(page => `${page} (${open.filter(row => row.page === page).map(row => row.label ?? '1 image').join(', ')})`).join('; ')}.` : null
    ].filter(Boolean).join('\n')
  }

  return { proposeDesign, setDesignMock, removeDesignPage, listDesignMocks, readDesignMockImage, designMocksPrompt, designProposalOutcome, reconcile }
}

const capabilityOf = (input: StageAttemptCapability): StageAttemptCapability =>
  ({ taskId: input.taskId, visitId: input.visitId, recordId: input.recordId, token: input.token })

export type DesignMockService = ReturnType<typeof createDesignMockService>
