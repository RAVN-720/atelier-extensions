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

/** The editor's limits, the validator's: past them adding is switched off. */
export const MAX_NODES = 200, MAX_EDGES = 400

/** A write that did not reach the host, or that it refused. */
export interface WriteFailure { message: string; retry: (() => void) | null }

interface Overlay<T> { value: T; /** The revision that holds it, once the host answered. */ rev: number | null }

export interface DiagramSession {
  /** What the editor shows: the confirmed content with the pending operations on top. */
  content: DiagramContent
  canUndo: boolean
  /** Edits on this device not handed to the agent yet. */
  unsent: number
  sending: boolean
  /** The last handover went and nothing changed since. */
  sent: boolean
  /** One line: operations a newer version or the host left out. */
  notice: string
  failure: WriteFailure | null
}

/** An undo step: what undoes a change, and whether that change came after the last handover. */
interface Step { inverse: DiagramOp; unsent: boolean }

class Diagram {
  base: DiagramContent
  baseRev: number
  ops: DiagramOp[] = []
  history: Step[] = []
  unsent = 0
  sent = false
  /** The revision the last handover answered with. */
  sentRev: number | null = null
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
    return this.view = { content: applyAll(this.base, this.ops), canUndo: this.history.length > 0, unsent: this.unsent, sending: this.sending, sent: this.sent, notice: this.notice, failure: this.failure }
  }
}

const failureText = (error: unknown) => error instanceof CallError && error.definitive ? error.message : plainFailure(error)
const refusal = (result: unknown, fallback: string) => new CallError(result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? result.error : fallback, true)

export class PageEdits {
  private readonly listeners = new Set<() => void>()
  private queue: Promise<void> = Promise.resolve()
  private checks = new Map<string, Overlay<boolean>>()
  private answers = new Map<string, Overlay<string>>()
  /** Answers whose message in the conversation is still owed (`posted: false`, or the call failed). */
  private readonly owed = new Set<string>()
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
  /**
   * A write was answered. Only a write that itself made the next revision (`wrote`, `baseRev + 1`) says
   * nothing else changed: then a diagram on `baseRev` is on `rev` too. Any other answer can hide someone
   * else's writes, so the diagrams stay where they are and the read that follows moves them (settle → rebase).
   */
  private acked(baseRev: number | null, rev: number, wrote: boolean, except?: Diagram) {
    if (baseRev !== null && wrote && rev === baseRev + 1) for (const diagram of this.diagrams.values()) if (diagram !== except && diagram.baseRev === baseRev) diagram.baseRev = rev
    this.ackRev = Math.max(this.ackRev, rev)
    void this.store.reread()
  }
  private fail(key: string, error: unknown, retry: (() => void) | null) { this.failures.set(key, { message: failureText(error), retry }) }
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
      if (result?.ok) { this.acked(baseRev, result.rev, result.wrote); return result.rev }
      if (result && 'changed' in result && result.changed) { baseRev = result.rev; continue }
      throw refusal(result, '主機沒有存下這個變更')
    }
    throw new CallError('頁面一直在更新，請稍後再試', true)
  }

  // ---- ask -------------------------------------------------------------------

  answer(blockId: string, confirmed: string | undefined): string | undefined {
    return this.answers.get(blockId)?.value ?? confirmed
  }
  /** The chosen answer still owes its message: choosing it again asks the host to post it. */
  answerOwed(blockId: string) { return this.owed.has(blockId) }
  /** `seen`: the question and the choice's words on screen, so the host refuses an answer to a question that changed. */
  choose(blockId: string, choiceId: string, seen: { question: string; label: string }) {
    const overlay: Overlay<string> = { value: choiceId, rev: null }
    this.answers.set(blockId, overlay)
    this.failures.delete(blockId)
    this.changed()
    const key = crypto.randomUUID()
    const again = () => this.choose(blockId, choiceId, seen)
    void this.run(async () => {
      if (this.answers.get(blockId) !== overlay) return
      try {
        const result = await this.call<TaskPageAnswerResult>('taskPage.answer', { canvasId: this.canvasId, blockId, choiceId, seen }, key)
        if (result && !result.ok && 'changed' in result && result.changed) {
          // The question changed under the person: show the new one, record nothing.
          if (this.answers.get(blockId) === overlay) this.answers.delete(blockId)
          this.owed.delete(blockId)
          await this.readAtLeast(result.rev)
          this.failures.set(blockId, { message: '問題已更新，請看過再選。', retry: null })
          return
        }
        if (!result?.ok) throw refusal(result, '主機沒有收下這個回答')
        overlay.rev = result.rev
        this.acked(null, result.rev, result.wrote)
        if (result.posted) { this.owed.delete(blockId); this.failures.delete(blockId) }
        else { this.owed.add(blockId); this.failures.set(blockId, { message: '回答已記下，對話裡的訊息沒有送出。', retry: again }) }
      } catch (error) {
        const lost = !(error instanceof CallError && error.definitive)
        // A refused answer goes back to what the page says; a lost one stays chosen. Either can be sent again.
        if (!lost && this.answers.get(blockId) === overlay) this.answers.delete(blockId)
        if (lost) this.owed.add(blockId)
        this.fail(blockId, error, again)
      } finally {
        this.changed()
      }
    })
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
  /** One completed gesture: shown now, saved after. Past the limits nothing is added. */
  apply(blockId: string, op: DiagramOp) {
    const diagram = this.diagrams.get(blockId)
    if (!diagram) return
    const before = diagram.view.content, after = applyOp(before, op)
    if (!after || overLimit(before, after)) return
    const inverse = inverseOf(before, op)
    if (inverse) { diagram.history.push({ inverse, unsent: true }); if (diagram.history.length > 60) diagram.history.shift() }
    this.change(blockId, diagram, op, 1)
  }
  /** Undoing a change not handed over takes it back; undoing one that was handed over is a change of its own. */
  undo(blockId: string) {
    const diagram = this.diagrams.get(blockId), step = diagram?.history.pop()
    if (!diagram || !step) return
    const before = diagram.view.content, after = applyOp(before, step.inverse)
    if (!after || overLimit(before, after)) { diagram.project(); this.changed(); return }
    this.change(blockId, diagram, step.inverse, step.unsent ? -1 : 1)
  }
  private change(blockId: string, diagram: Diagram, op: DiagramOp, unsent: 1 | -1) {
    diagram.ops.push(op)
    diagram.unsent = Math.max(0, diagram.unsent + unsent)
    diagram.sent = false
    diagram.notice = ''
    diagram.project()
    this.changed()
    this.save(blockId, diagram)
  }
  /** Saves the log as it is when its turn comes; what is added meanwhile goes next. */
  private save(blockId: string, diagram: Diagram) {
    diagram.failure = null
    void this.run(async () => {
      if (!diagram.ops.length) return
      diagram.saving = true
      const key = crypto.randomUUID()
      let sent = 0
      try {
        for (let attempt = 0; attempt < 4 && diagram.ops.length; attempt++) {
          sent = diagram.ops.length
          const content = applyAll(diagram.base, diagram.ops), baseRev = diagram.baseRev
          const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, blockId, op: { kind: 'diagram', ...serialize(content) } }, attempt ? crypto.randomUUID() : key)
          if (result?.ok) {
            // The page holds exactly this diagram at `rev`, whether this call wrote it or it was there already.
            diagram.base = content
            diagram.ops = diagram.ops.slice(sent)
            diagram.baseRev = result.rev
            this.acked(baseRev, result.rev, result.wrote, diagram)
            continue
          }
          if (!(result && 'changed' in result && result.changed)) throw refusal(result, '主機沒有存下這個變更')
          // Someone else wrote meanwhile: read their version and lay the log on it again.
          await this.readAtLeast(result.rev)
          if (!this.rebase(blockId, diagram)) throw new CallError('讀不到新版本，變更還在這台裝置上', false)
        }
        if (diagram.ops.length) throw new CallError('頁面一直在更新，變更還在這台裝置上', false)
      } catch (error) {
        if (error instanceof CallError && error.definitive) {
          // Refused: those edits are dropped and the diagram goes back to what was last saved, so the same content is never sent again.
          diagram.ops = diagram.ops.slice(sent)
          diagram.unsent = Math.max(0, diagram.unsent - sent)
          diagram.notice = `主機沒有收下最近的改動（${error.message}），已回到上次存下的樣子。`
        } else diagram.failure = { message: failureText(error), retry: () => { this.save(blockId, diagram); diagram.project(); this.changed() } }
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

  /**
   * 交給 agent is offered while this device has edits not handed over, or the host counts revisions of
   * the person not handed over (after a reload, or from another device) newer than the last handover here.
   */
  handover(blockId: string): number {
    const diagram = this.diagrams.get(blockId), detail = this.detail()
    if (!diagram) return 0
    if (diagram.unsent) return diagram.unsent
    const covered = diagram.sentRev !== null && (detail?.canvas.rev ?? 0) <= diagram.sentRev
    return covered ? 0 : detail?.handover?.[blockId]?.pending ?? 0
  }
  /** Once the saves are in, the host posts one message in the task's conversation with what the person changed. */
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
      const handed = diagram.unsent
      const result = await this.call<TaskPageSendEditsResult>('taskPage.sendEdits', { canvasId: this.canvasId, blockId }, crypto.randomUUID())
      if (!result?.ok) throw refusal(result, '沒有交出去')
      if (!result.posted) throw new CallError('變更已記下，對話裡的訊息沒有送出。', true)
      // What was made while it went is still to hand over.
      diagram.unsent = Math.max(0, diagram.unsent - handed)
      for (const step of diagram.history) step.unsent = false
      diagram.sentRev = result.rev
      diagram.sent = diagram.unsent === 0
      void this.store.reread()
    } catch (error) {
      diagram.failure = { message: failureText(error), retry: () => { void this.sendEdits(blockId) } }
    } finally {
      diagram.sending = false
      diagram.project()
      this.changed()
    }
  }
}

const overLimit = (before: DiagramContent, after: DiagramContent) =>
  after.nodes.length > Math.max(MAX_NODES, before.nodes.length) || after.edges.length > Math.max(MAX_EDGES, before.edges.length)

const pages = new WeakMap<CanvasStore, Map<string, PageEdits>>()
export function pageEdits(store: CanvasStore, canvasId: string): PageEdits {
  let byCanvas = pages.get(store)
  if (!byCanvas) { byCanvas = new Map(); pages.set(store, byCanvas) }
  let edits = byCanvas.get(canvasId)
  if (!edits) { edits = new PageEdits(store, canvasId); byCanvas.set(canvasId, edits) }
  return edits
}
