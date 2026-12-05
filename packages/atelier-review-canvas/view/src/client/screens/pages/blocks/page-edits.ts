import type { CanvasStore } from '../../../canvas/canvas-store'
import { CallError, plainFailure } from '../../../transport'
import { DRAWING_LIMITS, DRAWING_TYPES, findBlock, type DEdge, type DNode, type DiagramBlock, type DrawingElement, type TaskPageAnswerResult, type TaskPageEditOp, type TaskPageEditResult, type TaskPageSendEditsResult } from '../../../../shared/page-blocks'

/**
 * The person's writes on one blocks page (docs/page-blocks.md): ticks, answers and diagram edits.
 * Every write shows at once and stays shown until a read confirms it or the host refuses it;
 * they go one at a time, each on the newest revision this device knows. Lives outside React,
 * so leaving the page and coming back keeps what is on its way.
 */
type Job = () => Promise<void>
const RETRIES = [1000, 3000]
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** How long the drawing rests before it is saved: one save per pause, not per stroke. */
export const SAVE_AFTER_MS = 800

/** A write that did not reach the host, or that it refused. */
export interface WriteFailure { message: string; retry: (() => void) | null }

interface Overlay<T> { value: T; /** The revision that holds it, once the host answered. */ rev: number | null }

export interface DiagramSession {
  /** What the editor shows: the saved drawing with this device's pending changes, or null when the page has none yet (draw nodes and edges). */
  scene: DrawingElement[] | null
  nodes: DNode[]
  edges: DEdge[]
  /** Moves when `scene` changed under the editor (someone else's version, a refusal): the editor loads it again. */
  sceneVersion: number
  /** Shapes changed on this device not handed to the agent yet. */
  unsent: number
  sending: boolean
  /** The last handover went and nothing changed since. */
  sent: boolean
  /** One line: changes a newer version or the host left out. */
  notice: string
  failure: WriteFailure | null
}

const versions = (elements: readonly DrawingElement[]) => new Map(elements.map(element => [element.id, element.version]))
const sameScene = (a: readonly DrawingElement[] | null, b: readonly DrawingElement[] | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((element, index) => element.id === b[index].id && element.version === b[index].version))

/**
 * This device's changes laid on a newer drawing, shape by shape (Excalidraw's versions): a shape changed here
 * wins; one changed only there comes in; one deleted here and untouched there stays deleted.
 */
export function mergeDrawing(base: readonly DrawingElement[], local: readonly DrawingElement[], fresh: readonly DrawingElement[]): DrawingElement[] {
  const was = versions(base), mine = new Map(local.map(element => [element.id, element]))
  const changedHere = (element: DrawingElement) => was.get(element.id) !== element.version
  const out: DrawingElement[] = []
  for (const theirs of fresh) {
    const ours = mine.get(theirs.id)
    mine.delete(theirs.id)
    if (ours) out.push(changedHere(ours) ? ours : theirs)
    else if (!was.has(theirs.id) || was.get(theirs.id) !== theirs.version) out.push(theirs)
  }
  // Left here: drawn here, or changed here while deleted there.
  for (const ours of mine.values()) if (!was.has(ours.id) || changedHere(ours)) out.push(ours)
  return out
}

/** What a drawing saves: the kinds the page keeps, without deleted shapes. */
export const savable = (elements: readonly DrawingElement[]) => elements.filter(element => element.isDeleted !== true && DRAWING_TYPES.includes(element.type))
const drawingBytes = (elements: readonly DrawingElement[]) => new TextEncoder().encode(JSON.stringify(elements)).length

class Diagram {
  /** The drawing the page holds at `baseRev`, or what the editor drew from nodes and edges when it holds none. */
  base: DrawingElement[] | null
  nodes: DNode[]
  edges: DEdge[]
  baseRev: number
  /** The editor's drawing not saved yet. */
  local: DrawingElement[] | null = null
  /** Each shape's version as the editor last had it: a change is a shape whose version moved. */
  known = new Map<string, unknown>()
  /** Shapes changed since the last handover. */
  changed = new Set<string>()
  timer: ReturnType<typeof setTimeout> | null = null
  sceneVersion = 0
  sent = false
  /** The revision the last handover answered with. */
  sentRev: number | null = null
  sending = false
  saving = false
  notice = ''
  failure: WriteFailure | null = null
  view: DiagramSession
  constructor(block: DiagramBlock, rev: number) {
    this.base = block.drawing ?? null
    this.nodes = block.nodes ?? []
    this.edges = block.edges ?? []
    this.baseRev = rev
    this.view = this.project()
  }
  project(): DiagramSession {
    return this.view = { scene: this.local ?? this.base, nodes: this.nodes, edges: this.edges, sceneVersion: this.sceneVersion, unsent: this.changed.size, sending: this.sending, sent: this.sent, notice: this.notice, failure: this.failure }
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
  /**
   * The editor loaded these shapes (the session's scene, or the one it drew from nodes and edges): they are
   * where its changes are counted from, not changes themselves.
   */
  shown(blockId: string, elements: readonly DrawingElement[]) {
    const diagram = this.diagrams.get(blockId)
    if (!diagram) return
    diagram.known = versions(elements)
    if (!diagram.base) { diagram.base = savable(elements); diagram.project() }
  }
  /** The editor's drawing after any change; saved once it rests. Selection and scrolling change no shape and save nothing. */
  draw(blockId: string, elements: readonly DrawingElement[]) {
    const diagram = this.diagrams.get(blockId)
    if (!diagram) return
    const moved = elements.filter(element => diagram.known.get(element.id) !== element.version)
    if (!moved.length) return
    diagram.known = versions(elements)
    for (const element of moved) diagram.changed.add(element.id)
    diagram.local = savable(elements)
    diagram.sent = false
    diagram.notice = ''
    if (diagram.timer) clearTimeout(diagram.timer)
    diagram.timer = setTimeout(() => { diagram.timer = null; this.save(blockId, diagram) }, SAVE_AFTER_MS)
    diagram.project()
    this.changed()
  }
  /** Saves the drawing as it is when its turn comes; what is drawn meanwhile goes next. */
  private save(blockId: string, diagram: Diagram) {
    diagram.failure = null
    void this.run(async () => {
      if (!diagram.local) return
      const drawing = diagram.local
      if (drawing.length > DRAWING_LIMITS.elements || drawingBytes(drawing) > DRAWING_LIMITS.bytes) {
        diagram.notice = `這張圖太大了（最多 ${DRAWING_LIMITS.elements} 個圖形、${DRAWING_LIMITS.bytes / 1024} KB），最近的改動沒有存下。`
        this.restore(diagram)
        return
      }
      diagram.saving = true
      const key = crypto.randomUUID()
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const sending = diagram.local!, baseRev = diagram.baseRev
          const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, blockId, op: { kind: 'diagram', drawing: sending } }, attempt ? crypto.randomUUID() : key)
          if (result?.ok) {
            // The page holds exactly this drawing at `rev`, whether this call wrote it or it was there already.
            diagram.base = sending
            diagram.baseRev = result.rev
            if (diagram.local === sending) diagram.local = null
            this.acked(baseRev, result.rev, result.wrote, diagram)
            return
          }
          if (!(result && 'changed' in result && result.changed)) throw refusal(result, '主機沒有存下這個變更')
          // Someone else wrote meanwhile: read their version and lay this drawing on it.
          await this.readAtLeast(result.rev)
          if (!this.rebase(blockId, diagram)) throw new CallError('讀不到新版本，變更還在這台裝置上', false)
          if (!diagram.local) return
        }
        throw new CallError('頁面一直在更新，變更還在這台裝置上', false)
      } catch (error) {
        if (error instanceof CallError && error.definitive) {
          // Refused: the drawing goes back to what was last saved, so the same content is never sent again.
          diagram.notice = `主機沒有收下最近的改動（${error.message}），已回到上次存下的樣子。`
          this.restore(diagram)
        } else diagram.failure = { message: failureText(error), retry: () => { this.save(blockId, diagram); diagram.project(); this.changed() } }
      } finally {
        diagram.saving = false
        diagram.project()
        this.changed()
      }
    })
  }
  /** Drops the pending drawing and has the editor show the saved one. */
  private restore(diagram: Diagram) {
    diagram.local = null
    diagram.changed.clear()
    diagram.sceneVersion++
    diagram.project()
    this.changed()
  }
  private async readAtLeast(rev: number) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((this.detail()?.canvas.rev ?? 0) >= rev) return
      await this.store.reread()
    }
  }
  /**
   * Moves a diagram onto the newest read, keeping this device's pending changes on top. True when it moved;
   * the editor reloads only when what it shows changed (a write to another block leaves it alone).
   */
  private rebase(blockId: string, diagram: Diagram): boolean {
    const detail = this.detail()
    if (!detail || detail.canvas.rev <= diagram.baseRev) return false
    const block = findBlock(detail.doc.blocks, blockId)
    if (!block || block.type !== 'diagram') return false
    diagram.baseRev = detail.canvas.rev
    const nodes = block.nodes ?? [], edges = block.edges ?? []
    if (block.drawing) {
      if (sameScene(block.drawing, diagram.base)) return true
      const shown = diagram.local ?? diagram.base
      if (diagram.local && diagram.base) diagram.local = mergeDrawing(diagram.base, diagram.local, block.drawing)
      diagram.base = block.drawing
      diagram.nodes = nodes; diagram.edges = edges
      if (!sameScene(diagram.local ?? diagram.base, shown)) diagram.sceneVersion++
    } else if (JSON.stringify([nodes, edges]) !== JSON.stringify([diagram.nodes, diagram.edges])) {
      // The agent wrote steps and connections without a drawing: the editor draws them anew.
      if (diagram.local) diagram.notice = 'agent 重畫了這張圖，你剛才的改動沒有套上。'
      diagram.local = null
      diagram.base = null
      diagram.nodes = nodes; diagram.edges = edges
      diagram.changed.clear()
      diagram.sceneVersion++
    }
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
    if (diagram.changed.size) return diagram.changed.size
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
      // A drawing still resting is saved now.
      if (diagram.timer) { clearTimeout(diagram.timer); diagram.timer = null; this.save(blockId, diagram) }
      await this.flushed()
      if (diagram.failure || diagram.local) return
      const handed = new Set(diagram.changed)
      const result = await this.call<TaskPageSendEditsResult>('taskPage.sendEdits', { canvasId: this.canvasId, blockId }, crypto.randomUUID())
      if (!result?.ok) throw refusal(result, '沒有交出去')
      if (!result.posted) throw new CallError('變更已記下，對話裡的訊息沒有送出。', true)
      // What was made while it went is still to hand over.
      for (const id of handed) diagram.changed.delete(id)
      diagram.sentRev = result.rev
      diagram.sent = diagram.changed.size === 0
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

const pages = new WeakMap<CanvasStore, Map<string, PageEdits>>()
export function pageEdits(store: CanvasStore, canvasId: string): PageEdits {
  let byCanvas = pages.get(store)
  if (!byCanvas) { byCanvas = new Map(); pages.set(store, byCanvas) }
  let edits = byCanvas.get(canvasId)
  if (!edits) { edits = new PageEdits(store, canvasId); byCanvas.set(canvasId, edits) }
  return edits
}
