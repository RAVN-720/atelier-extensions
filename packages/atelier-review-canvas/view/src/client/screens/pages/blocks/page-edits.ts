import type { CanvasStore } from '../../../canvas/canvas-store'
import { CallError, plainFailure } from '../../../transport'
import { findBlock, type DiagramBlock, type TaskPageAnswerResult, type TaskPageEditOp, type TaskPageEditResult, type TaskPageSendEditsResult } from '../../../../shared/page-blocks'
import { applyAll, applyOp, inverseOf, placeNodes, replay, serialize, type DiagramContent, type DiagramOp } from './diagram-model'

/**
 * The person's writes on one blocks page (docs/page-blocks.md): ticks, answers and diagram edits.
 * Every write shows at once and stays shown until a read confirms it or the host refuses it;
 * they go one at a time, each on the newest revision this device knows. Lives outside React,
 * so leaving the page and coming back keeps what is on its way.
 */
type Job = () => Promise<void>
const RETRIES = [1000, 3000]
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A write that did not reach the host, or that it refused. */
export interface WriteFailure { message: string; retry: (() => void) | null }

interface Overlay<T> { value: T; /** The revision that holds it, once the host answered. */ rev: number | null }

export interface DiagramSession {
  /** What the editor shows: the confirmed content with the pending operations on top. */
  content: DiagramContent
  /** Undo steps, newest last. */
  canUndo: boolean
  /** Edits since the last 交給 agent. */
  changes: number
  sent: boolean
  sending: boolean
  /** Operations a newer version left no room for, named in one line. */
  notice: string
  failure: WriteFailure | null
}

class Diagram {
  base: DiagramContent
  baseRev: number
  ops: DiagramOp[] = []
  history: DiagramOp[] = []
  changes = 0
  /** The revision before the person's first saved edit since the last send. */
  fromRev: number | null = null
  sent = false
  sending = false
  saving = false
  notice = ''
  failure: WriteFailure | null = null
  view: DiagramSession
  constructor(block: DiagramBlock, rev: number) {
    this.base = { nodes: placeNodes(block.nodes ?? [], block.edges ?? []), edges: block.edges ?? [] }
    this.baseRev = rev
    this.view = this.project()
  }
  project(): DiagramSession {
    return this.view = { content: applyAll(this.base, this.ops), canUndo: this.history.length > 0, changes: this.changes, sent: this.sent, sending: this.sending, notice: this.notice, failure: this.failure }
  }
}

export class PageEdits {
  private readonly listeners = new Set<() => void>()
  private queue: Promise<void> = Promise.resolve()
  private checks = new Map<string, Overlay<boolean>>()
  private answers = new Map<string, Overlay<string>>()
  private readonly diagrams = new Map<string, Diagram>()
  private readonly failures = new Map<string, WriteFailure>()
  /** The newest revision a write of this device was answered with. */
  private ackRev = 0
  version = 0

  constructor(private readonly store: CanvasStore, readonly canvasId: string) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getVersion = () => this.version
  private changed() { this.version++; for (const listener of [...this.listeners]) listener() }

  private detail() { return this.store.get().details[this.canvasId] }
  /** The newest revision known here: the last read, or a write answered after it. */
  rev() { return Math.max(this.detail()?.canvas.rev ?? 0, this.ackRev) }

  private run(job: Job) { this.queue = this.queue.then(job, job); return this.queue }
  /** Resolves once every write queued so far is done. */
  flushed() { return this.queue }

  /** A keyed call: a lost answer is asked again with the same key, so the host applies it once. */
  private async call<T>(path: string, input: unknown, key: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.store.client.call<T>(path, input, key) } catch (error) {
        if (error instanceof CallError && error.definitive) throw error
        if (attempt >= RETRIES.length) throw error
        await sleep(RETRIES[attempt])
      }
    }
  }
  private acked(baseRev: number | null, rev: number) {
    // Writes go one at a time: a diagram still on the revision this write started from is on the new one too.
    if (baseRev !== null) for (const diagram of this.diagrams.values()) if (diagram.baseRev === baseRev) diagram.baseRev = rev
    this.ackRev = Math.max(this.ackRev, rev)
    void this.store.reread()
  }
  private fail(key: string, error: unknown, retry: (() => void) | null) {
    this.failures.set(key, { message: error instanceof CallError && error.definitive ? error.message : plainFailure(error), retry })
  }
  failure(key: string) { return this.failures.get(key) ?? null }

  // ---- checklist -------------------------------------------------------------

  checked(blockId: string, itemId: string, confirmed: boolean): boolean {
    const overlay = this.checks.get(`${blockId}/${itemId}`)
    return overlay ? overlay.value : confirmed
  }
  check(blockId: string, itemId: string, checked: boolean) {
    const slot = `${blockId}/${itemId}`, overlay: Overlay<boolean> = { value: checked, rev: null }
    this.checks.set(slot, overlay)
    this.failures.delete(blockId)
    this.changed()
    const key = crypto.randomUUID()
    const write = () => this.run(async () => {
      if (this.checks.get(slot) !== overlay) return
      try {
        overlay.rev = await this.edit(blockId, { kind: 'check', itemId, checked }, key)
        this.failures.delete(blockId)
      } catch (error) {
        const lost = !(error instanceof CallError && error.definitive)
        // A refused tick goes back to what the page says; a lost one stays with a way to send it again.
        if (!lost && this.checks.get(slot) === overlay) this.checks.delete(slot)
        this.fail(blockId, error, lost ? () => { this.failures.delete(blockId); this.changed(); void write() } : null)
      }
      this.changed()
    })
    void write()
  }
  /** `taskPage.edit` on the newest revision; a newer one moves it there and asks again. */
  private async edit(blockId: string, op: TaskPageEditOp, key: string): Promise<number> {
    let baseRev = this.rev()
    for (let attempt = 0; attempt < 4; attempt++) {
      const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, blockId, op }, attempt ? crypto.randomUUID() : key)
      if (result?.ok) { this.acked(baseRev, result.rev); return result.rev }
      if (result && 'changed' in result && result.changed) { baseRev = result.rev; continue }
      throw new CallError(result && 'error' in result ? result.error : '主機沒有存下這個變更', true)
    }
    throw new CallError('頁面一直在更新，請稍後再試', true)
  }

  // ---- ask -------------------------------------------------------------------

  answer(blockId: string, confirmed: string | undefined): string | undefined {
    return this.answers.get(blockId)?.value ?? confirmed
  }
  choose(blockId: string, choiceId: string) {
    const overlay: Overlay<string> = { value: choiceId, rev: null }
    this.answers.set(blockId, overlay)
    this.failures.delete(blockId)
    this.changed()
    const key = crypto.randomUUID()
    const write = () => this.run(async () => {
      if (this.answers.get(blockId) !== overlay) return
      try {
        const result = await this.call<TaskPageAnswerResult>('taskPage.answer', { canvasId: this.canvasId, blockId, choiceId }, key)
        if (!result?.ok) throw new CallError(result && 'error' in result ? result.error : '主機沒有收下這個回答', true)
        overlay.rev = result.rev
        this.acked(null, result.rev)
        this.failures.delete(blockId)
      } catch (error) {
        const lost = !(error instanceof CallError && error.definitive)
        // A refused answer goes back to what the page says; a lost one stays chosen with a way to send it again.
        if (!lost && this.answers.get(blockId) === overlay) this.answers.delete(blockId)
        this.fail(blockId, error, lost ? () => { this.failures.delete(blockId); this.changed(); void write() } : null)
      }
      this.changed()
    })
    void write()
  }

  /** Drops what a read now shows. Called with every confirmed read of the page. */
  settle() {
    const detail = this.detail()
    if (!detail) return
    let changed = false
    for (const [slot, overlay] of this.checks) {
      if (overlay.rev === null || detail.canvas.rev < overlay.rev) continue
      this.checks.delete(slot); changed = true
    }
    for (const [blockId, overlay] of this.answers) {
      if (overlay.rev === null || detail.canvas.rev < overlay.rev) continue
      this.answers.delete(blockId); changed = true
    }
    for (const [blockId, diagram] of this.diagrams) if (!diagram.saving && detail.canvas.rev > diagram.baseRev) changed = this.rebase(blockId, diagram) || changed
    if (changed) this.changed()
  }

  // ---- diagram -----------------------------------------------------------------

  diagram(block: DiagramBlock, rev: number): DiagramSession {
    let diagram = this.diagrams.get(block.id)
    if (!diagram) { diagram = new Diagram(block, rev); this.diagrams.set(block.id, diagram) }
    return diagram.view
  }
  /** One completed gesture: shown now, saved after. */
  apply(blockId: string, op: DiagramOp) {
    const diagram = this.diagrams.get(blockId)
    if (!diagram) return
    const before = diagram.view.content, after = applyOp(before, op)
    if (!after) return
    const inverse = inverseOf(before, op)
    if (inverse) { diagram.history.push(inverse); if (diagram.history.length > 60) diagram.history.shift() }
    diagram.ops.push(op)
    diagram.changes++
    diagram.sent = false
    diagram.notice = ''
    diagram.project()
    this.changed()
    this.save(blockId, diagram)
  }
  undo(blockId: string) {
    const diagram = this.diagrams.get(blockId), inverse = diagram?.history.pop()
    if (!diagram || !inverse) return
    const next = applyOp(diagram.view.content, inverse)
    if (next) { diagram.ops.push(inverse); diagram.changes = Math.max(0, diagram.changes - 1); diagram.sent = false }
    diagram.project()
    this.changed()
    if (next) this.save(blockId, diagram)
  }
  /** Saves the log as it is when its turn comes; what is added meanwhile goes next. */
  private save(blockId: string, diagram: Diagram) {
    diagram.failure = null
    void this.run(async () => {
      if (!diagram.ops.length) return
      diagram.saving = true
      const key = crypto.randomUUID()
      try {
        for (let attempt = 0; attempt < 4 && diagram.ops.length; attempt++) {
          const sent = diagram.ops.length, content = applyAll(diagram.base, diagram.ops), baseRev = diagram.baseRev
          const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, blockId, op: { kind: 'diagram', ...serialize(content) } }, attempt ? crypto.randomUUID() : key)
          if (result?.ok) {
            diagram.fromRev ??= baseRev
            diagram.base = content
            diagram.ops = diagram.ops.slice(sent)
            this.acked(baseRev, result.rev)
            diagram.baseRev = result.rev
            continue
          }
          if (!(result && 'changed' in result && result.changed)) throw new CallError(result && 'error' in result ? result.error : '主機沒有存下這個變更', true)
          // Someone else wrote meanwhile: read their version and lay the log on it again.
          await this.readAtLeast(result.rev)
          if (!this.rebase(blockId, diagram)) throw new CallError('讀不到新版本，變更還在這台裝置上', false)
        }
        if (diagram.ops.length) throw new CallError('頁面一直在更新，變更還在這台裝置上', false)
      } catch (error) {
        diagram.failure = { message: error instanceof CallError && error.definitive ? error.message : plainFailure(error), retry: () => { this.save(blockId, diagram); diagram.project(); this.changed() } }
      } finally {
        diagram.saving = false
        diagram.project()
        this.changed()
      }
    })
  }
  private async readAtLeast(rev: number) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((this.detail()?.canvas.rev ?? 0) >= rev) return
      await this.store.reread()
    }
  }
  /** Moves a diagram onto the newest read, replaying its pending operations. */
  private rebase(blockId: string, diagram: Diagram): boolean {
    const detail = this.detail()
    if (!detail || detail.canvas.rev <= diagram.baseRev) return false
    const block = findBlock(detail.doc.blocks, blockId)
    if (!block || block.type !== 'diagram') return false
    const fresh = { nodes: placeNodes(block.nodes ?? [], block.edges ?? []), edges: block.edges ?? [] }
    const { kept, dropped } = replay(fresh, diagram.ops, diagram.base)
    diagram.base = fresh
    diagram.baseRev = detail.canvas.rev
    diagram.ops = kept
    // Undo steps were made on the old version; the ones that no longer fit are skipped when pressed.
    if (dropped.length) diagram.notice = `${dropped.map(name => `「${name}」`).join('、')}在新版已不存在，這${dropped.length > 1 ? '些' : ''}改動沒有套上。`
    diagram.project()
    return true
  }
  /** 交給 agent: once the saves are in, one message in the task's conversation with what changed since `fromRev`. */
  async sendEdits(blockId: string) {
    const diagram = this.diagrams.get(blockId)
    if (!diagram || diagram.sending) return
    diagram.sending = true
    diagram.failure = null
    diagram.project()
    this.changed()
    try {
      await this.flushed()
      if (diagram.failure || diagram.ops.length) return
      if (diagram.fromRev === null) throw new CallError('沒有可以交出的變更', true)
      const result = await this.call<TaskPageSendEditsResult>('taskPage.sendEdits', { canvasId: this.canvasId, blockId, fromRev: diagram.fromRev }, crypto.randomUUID())
      if (!result?.ok) throw new CallError(result && 'error' in result ? result.error : '沒有交出去', true)
      diagram.fromRev = null
      diagram.changes = 0
      diagram.sent = true
    } catch (error) {
      diagram.failure = { message: error instanceof CallError && error.definitive ? error.message : plainFailure(error), retry: () => { void this.sendEdits(blockId) } }
    } finally {
      diagram.sending = false
      diagram.project()
      this.changed()
    }
  }
}

const pages = new WeakMap<CanvasStore, Map<string, PageEdits>>()
export function pageEdits(store: CanvasStore, canvasId: string): PageEdits {
  let byCanvas = pages.get(store)
  if (!byCanvas) { byCanvas = new Map(); pages.set(store, byCanvas) }
  let edits = byCanvas.get(canvasId)
  if (!edits) { edits = new PageEdits(store, canvasId); byCanvas.set(canvasId, edits) }
  return edits
}
