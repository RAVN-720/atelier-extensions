import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import type { CanvasStore } from '../../../canvas/canvas-store'
import { CallError, plainFailure } from '../../../transport'
import { bridge } from '../../../../../bridge'
import { DRAWIO_LIMITS, DrawioError, diffDrawio, drawioChangeCount, mergeDrawio, normalizeDrawio, parseDrawio } from '../../../../shared/drawio-xml'
import { DRAWING_LIMITS, DRAWING_TYPES, describeDrawioDiff, findBlock, type DEdge, type DNode, type DiagramBlock, type DrawingElement, type DrawioBlock, type TaskPageAnswerResult, type TaskPageCommentResult, type TaskPageEditOp, type TaskPageEditResult, type TaskPageSendEditsResult } from '../../../../shared/page-blocks'
import type { CanvasAnchor } from '../../../../shared/contracts/canvas'

/**
 * The person's writes on one blocks page (docs/page-blocks.md): ticks, answers, diagram, draw.io and text edits, comments.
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

/** What one mounted draw.io editor is told; the frame posts it into the editor (DrawioFrame). */
export interface DrawioPort {
  /** Replaces what the editor holds (its undo history and its own base included). */
  load(xml: string): void
  /** draw.io's own merge: the editor applies what changed from its base to `xml` and keeps what the person changed meanwhile. */
  merge(xml: string): void
}

export interface DrawioSession {
  /** The file as this device has it: the saved one with the person's changes not saved yet, also one that cannot be saved. */
  xml: string
  /** The page revision the saved file is from. */
  rev: number
  /** Changes not saved yet, or a save on its way. */
  saving: boolean
  /** The latest change could not be saved (`failure` says why): it stays on this device until it is saved or discarded. */
  unsaved: boolean
  /** This view holds changes not saved (改回上次存下的 drops them); false while only drafts of closed views wait to be taken over. */
  draft: boolean
  /** Shapes, connectors and pages changed on this device not handed to the agent yet. */
  unsent: number
  sending: boolean
  sent: boolean
  /** What a newer version brought, until dismissed; `waiting`: it reaches the editor once the held file is corrected. */
  update: { count: number; lines: string[]; waiting: boolean } | null
  notice: string
  failure: WriteFailure | null
  /** The editor that edits this diagram on this device; any other place shows that it is edited there. */
  holder: DrawioPort | null
}

/** The file in the form the page stores, or null when it is no draw.io file (or is compressed). */
const drawioOf = (xml: string): string | null => { try { return normalizeDrawio(xml) } catch { return null } }
const OVER = '，最近的改動沒有存下；刪掉一些後會自動儲存。'
/** Why the editor's file cannot be saved, in the person's words; '' when it can. */
function drawioTrouble(xml: string): string {
  try { parseDrawio(xml) } catch (error) {
    const limit = error instanceof DrawioError ? error.limit : undefined
    if (limit === 'pages') return msg`這張圖超過 ${DRAWIO_LIMITS.pages} 頁的上限${uiText(OVER)}`
    if (limit === 'cells') return msg`這張圖超過 ${DRAWIO_LIMITS.cells} 個圖形的上限${uiText(OVER)}`
    return uiText('編輯器傳來的內容讀不懂，最近的改動沒有存下。')
  }
  return new TextEncoder().encode(xml).length > DRAWIO_LIMITS.bytes ? msg`這張圖超過 ${DRAWIO_LIMITS.bytes / 1024} KB 的上限${uiText(OVER)}` : ''
}
/** Each page's settings, cells and stacking order, and the order of the pages, by key, as a file holds them. */
function drawioParts(xml: string): Map<string, string> {
  const parts = new Map<string, string>(), pages = parseDrawio(xml).pages
  parts.set('#pages', JSON.stringify(pages.map(page => page.id)))
  for (const page of pages) {
    parts.set(page.id, JSON.stringify([page.attrs, page.model]))
    parts.set(`${page.id}#order`, JSON.stringify(page.cells.map(cell => cell.id)))
    for (const cell of page.cells) parts.set(`${page.id}/${cell.id}`, cell.xml)
  }
  return parts
}
/** The pages and cells that differ between two versions: what the person changed in one autosave. */
function drawioMoved(before: string, after: string): string[] {
  const a = drawioParts(before), b = drawioParts(after)
  return [...new Set([...a.keys(), ...b.keys()])].filter(key => a.get(key) !== b.get(key))
}

class Drawio {
  readonly id: string
  /** The file the page holds at `baseRev`. */
  base: string
  baseRev: number
  local: string | null = null
  /** What the editor holds when it is no file the page can take (unreadable, over a limit); `failure` says why. */
  held: string | null = null
  /** The saved file the held file was made on; null when the held file is on `base`. */
  heldFrom: string | null = null
  /**
   * The editor loaded the held file, so draw.io merges from that file: a newer version merged in would undo
   * what is held. Newer versions wait and are laid on the held file once it is corrected.
   */
  heldLoaded = false
  /** This view's own draft is kept under its own key, so a draft of another view is never overwritten or cleared. */
  readonly session = crypto.randomUUID()
  /** The draft this view should keep in the device's storage, and the one storage confirmed (null: none). */
  keep: string | null = null
  kept: string | null = null
  persisting = false
  /** Storage refused the draft: the unsaved changes are only in this view until a retry keeps them. */
  keepFailure: WriteFailure | null = null
  /** Drafts of closed views taken over, not laid onto the file yet; and those laid on, still to be removed from storage. */
  pending: [string, string][] = []
  absorbed: string[] = []
  /** Settles once the drafts of closed views were taken over; the editor loads the file after that. */
  adopted: Promise<void> = Promise.resolve()
  /** Storage refused to hand this view the drafts of closed views: they stay there, shown as not saved here, until a retry takes them. */
  takeFailure: WriteFailure | null = null
  /** The pages and cells changed since the last handover. */
  changed = new Set<string>()
  timer: ReturnType<typeof setTimeout> | null = null
  sent = false
  sentRev: number | null = null
  sending = false
  saving = false
  notice = ''
  failure: WriteFailure | null = null
  update: DrawioSession['update'] = null
  holder: DrawioPort | null = null
  /** The holder once its editor asked for the file; null until then. */
  ready: DrawioPort | null = null
  /** What the editor merges from: the file it loaded or last merged. */
  shown = ''
  /** The saved file `shown` was made from; differs from `shown` when the editor loaded unsaved changes. */
  shownFrom = ''
  /** What the editor holds as far as this device knows: its last autosave, or the expected result of a merge. */
  known = ''
  merging = false
  /** `shownFrom` before the merge on its way: what the editor's file was made on if draw.io cannot apply it. */
  mergingFrom = ''
  view: DrawioSession
  constructor(block: DrawioBlock, rev: number) {
    this.id = block.id
    this.base = drawioOf(block.xml) ?? block.xml
    this.baseRev = rev
    this.view = this.project()
  }
  project(): DrawioSession {
    const draft = this.held ?? this.local
    // A write storage refused shows first: what a reload would find is not what this view shows.
    const failure = this.keepFailure ?? this.takeFailure ?? this.failure
    return this.view = { xml: draft ?? this.base, rev: this.baseRev, saving: this.saving || !!draft, unsaved: !!failure && (draft !== null || !!this.takeFailure), draft: draft !== null, unsent: this.changed.size, sending: this.sending, sent: this.sent, update: this.update, notice: this.notice, failure, holder: this.holder }
  }
}

/** One text field the person is editing, or whose saved text a read has not shown yet. */
export interface TextSession {
  /** What the field shows: the person's text, saved or not. */
  text: string
  /** The field was changed meanwhile: its text now (null: it is gone). The person's text stays until they choose. */
  conflict: { current: string | null } | null
  failure: WriteFailure | null
  /** Moves when the field's text was replaced from outside the editor (用新的): an open editor draws it again. */
  version: number
}
class TextEdit {
  /** What the page holds at `path` as far as this device knows: what an edit's `before` carries. */
  base: string
  text: string
  timer: ReturnType<typeof setTimeout> | null = null
  inflight = false
  /** An editor has the field: a read never replaces its text. */
  focused = false
  /** The revision that holds `text`, once the host answered. */
  rev: number | null = null
  conflict: TextSession['conflict'] = null
  failure: WriteFailure | null = null
  version = 0
  view: TextSession
  constructor(readonly path: string, base: string) { this.base = base; this.text = base; this.view = this.project() }
  project(): TextSession { return this.view = { text: this.text, conflict: this.conflict, failure: this.failure, version: this.version } }
  get unsaved() { return this.text !== this.base || !!this.timer || this.inflight }
}

/** A message of this device that a read does not show yet. */
export interface SentMessage { messageId: string; body: string; at: number; posted: boolean }

export const failureText = (error: unknown) => error instanceof CallError && error.definitive ? error.message : plainFailure(error)
const refusal = (result: unknown, fallback: string) => new CallError(result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? result.error : fallback, true)

export class PageEdits {
  private readonly listeners = new Set<() => void>()
  private queue: Promise<void> = Promise.resolve()
  private checks = new Map<string, Overlay<boolean>>()
  private answers = new Map<string, Overlay<string>>()
  /** Answers whose message in the conversation is still owed (`posted: false`, or the call failed). */
  private readonly owed = new Set<string>()
  private readonly diagrams = new Map<string, Diagram>()
  private readonly drawios = new Map<string, Drawio>()
  private readonly failures = new Map<string, WriteFailure>()
  private readonly texts = new Map<string, TextEdit>()
  /** Fields saved since the last text handover. */
  private readonly textUnsent = new Set<string>()
  private textSentRev: number | null = null
  textSending = false
  /** The last text handover went and nothing changed since. */
  textSent = false
  textFailure: WriteFailure | null = null
  /** Comments and replies sent from here that the page does not show yet, by thread. */
  private readonly sentMessages = new Map<string, SentMessage[]>()
  /** Comment messages kept by the host but not posted into the conversation, with the way to post them again. */
  private readonly unposted = new Map<string, () => Promise<void>>()
  /** Threads marked 已解決 here that a read still lists. */
  private readonly resolving = new Set<string>()
  /** This view's window in the device's drafts: its drafts are its own while it is open. */
  private window: Promise<string> | null = null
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
  private acked(baseRev: number | null, rev: number, wrote: boolean, except?: Diagram | Drawio) {
    if (baseRev !== null && wrote && rev === baseRev + 1) for (const diagram of [...this.diagrams.values(), ...this.drawios.values()]) if (diagram !== except && diagram.baseRev === baseRev) diagram.baseRev = rev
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
      throw refusal(result, uiText('主機沒有存下這個變更'))
    }
    throw new CallError(uiText('頁面一直在更新，請稍後再試'), true)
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
          this.failures.set(blockId, { message: uiText('問題已更新，請看過再選。'), retry: null })
          return
        }
        if (!result?.ok) throw refusal(result, uiText('主機沒有收下這個回答'))
        overlay.rev = result.rev
        this.acked(null, result.rev, result.wrote)
        if (result.posted) { this.owed.delete(blockId); this.failures.delete(blockId) }
        else { this.owed.add(blockId); this.failures.set(blockId, { message: uiText('回答已記下，對話裡的訊息沒有送出。'), retry: again }) }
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
    for (const [blockId, drawio] of this.drawios) if (!drawio.saving && detail.canvas.rev > drawio.baseRev) changed = this.bringIn(blockId, drawio) || changed
    for (const [path, field] of this.texts) {
      if (field.focused || field.unsaved || field.conflict || field.failure) continue
      // Nothing saved from here, or a read at the saved revision: the page's text shows (ours, or what came after it).
      if (field.rev === null || detail.canvas.rev >= field.rev) { this.texts.delete(path); changed = true }
    }
    for (const [threadId, sent] of this.sentMessages) {
      const thread = detail.threads.find(entry => entry.id === threadId)
      const left = thread ? sent.filter(message => !thread.messages.some(entry => entry.id === message.messageId)) : sent
      if (left.length !== sent.length) { changed = true; if (left.length) this.sentMessages.set(threadId, left); else this.sentMessages.delete(threadId) }
    }
    for (const threadId of this.resolving) if (!detail.threads.some(thread => thread.id === threadId)) { this.resolving.delete(threadId); changed = true }
    if (changed) this.changed()
  }

  // ---- text fields ---------------------------------------------------------------

  /** Every field with a session, for words whose field left the page. */
  textSessions(): [string, TextSession][] { return [...this.texts].map(([path, field]) => [path, field.view]) }
  /** The field's session, or null while the page's own text is shown. */
  text(path: string): TextSession | null { return this.texts.get(path)?.view ?? null }
  /** An editor took the field (or let it go): while it has it, a read never replaces its text; letting go saves at once. */
  focusText(path: string, confirmed: string, focused: boolean) {
    let field = this.texts.get(path)
    if (!field && !focused) return
    if (!field) { field = new TextEdit(path, confirmed); this.texts.set(path, field) }
    field.focused = focused
    if (!focused) { this.saveText(field); this.settle() }
  }
  /** The person typed (never called mid-composition): saved once typing rests, or when the editor lets the field go. */
  typeText(path: string, confirmed: string, text: string) {
    let field = this.texts.get(path)
    if (!field) { field = new TextEdit(path, confirmed); this.texts.set(path, field) }
    if (field.text === text) return
    field.text = text
    this.textSent = false
    if (field.timer) clearTimeout(field.timer)
    const typed = field
    typed.timer = setTimeout(() => { typed.timer = null; this.saveText(typed) }, SAVE_AFTER_MS)
    field.project()
    this.changed()
  }
  /** 用我的: the person's text over the field's new one. */
  keepMine(path: string) {
    const field = this.texts.get(path)
    if (!field?.conflict || field.conflict.current === null) return
    field.base = field.conflict.current
    field.conflict = null
    this.saveText(field)
  }
  /** 用新的: the field's new text replaces the person's. */
  takeTheirs(path: string) {
    const field = this.texts.get(path)
    if (!field?.conflict) return
    if (field.timer) { clearTimeout(field.timer); field.timer = null }
    const current = field.conflict.current
    field.conflict = null
    if (current === null) { this.texts.delete(path); this.changed(); return }
    field.base = field.text = current
    field.version++
    field.project()
    this.changed()
  }
  /** Single flight per field: what is typed while a save is out goes in the next one. */
  private saveText(field: TextEdit) {
    if (field.timer) { clearTimeout(field.timer); field.timer = null }
    if (field.inflight || field.conflict || field.text === field.base) { field.project(); this.changed(); return }
    field.inflight = true
    field.failure = null
    field.project()
    this.changed()
    const key = crypto.randomUUID()
    void this.run(async () => {
      const after = field.text, before = field.base, baseRev = this.rev()
      try {
        const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, op: { kind: 'text', path: field.path, before, after } }, key)
        if (result?.ok) {
          field.base = after
          field.rev = result.rev
          if (result.wrote) this.textUnsent.add(field.path)
          this.acked(baseRev, result.rev, result.wrote)
        } else if (result && 'changed' in result && result.changed) {
          // Someone changed this field meanwhile: the person's words stay, and they choose which text stays.
          if (result.current === after) { field.base = after; field.rev = result.rev } else field.conflict = { current: result.current ?? null }
          void this.store.reread()
        } else throw refusal(result, uiText('主機沒有存下這段文字'))
      } catch (error) {
        field.failure = { message: failureText(error), retry: () => { field.failure = null; this.saveText(field) } }
      } finally {
        field.inflight = false
        field.project()
        this.changed()
        // Typed while it was out: the next save follows.
        if (!field.conflict && !field.failure && !field.timer && field.text !== field.base) this.saveText(field)
      }
    })
  }
  /** Whether a text field holds anything not saved, refused, or in conflict. */
  textOpen() { return [...this.texts.values()].some(field => field.unsaved || field.conflict || field.failure) }

  /** 交給 agent for text: offered for fields saved here since the last handover, or the host's count (after a reload, another device). */
  textHandover(): number {
    if (this.textUnsent.size) return this.textUnsent.size
    const detail = this.detail(), pending = detail?.handover?.text?.pending
    const covered = this.textSentRev !== null && (detail?.canvas.rev ?? 0) <= this.textSentRev
    return covered ? 0 : Number(pending) || 0
  }
  /** Saves what still rests, then the host posts one message with the person's text changes. */
  async sendText() {
    if (this.textSending) return
    this.textSending = true
    this.textFailure = null
    this.changed()
    try {
      for (const field of this.texts.values()) if (field.timer) this.saveText(field)
      await this.flushed()
      if ([...this.texts.values()].some(field => field.conflict || field.failure || field.text !== field.base)) throw new CallError(uiText('有文字還沒存好，先處理標出的那幾段。'), true)
      const handed = new Set(this.textUnsent)
      const result = await this.call<TaskPageSendEditsResult>('taskPage.sendEdits', { canvasId: this.canvasId }, crypto.randomUUID())
      if (!result?.ok) throw refusal(result, uiText('沒有交出去'))
      if (!result.posted) throw new CallError(uiText('變更已記下，對話裡的訊息沒有送出。'), true)
      for (const path of handed) this.textUnsent.delete(path)
      this.textSentRev = result.rev
      this.textSent = this.textUnsent.size === 0
      void this.store.reread()
    } catch (error) {
      this.textFailure = { message: failureText(error), retry: () => { void this.sendText() } }
    } finally {
      this.textSending = false
      this.changed()
    }
  }

  // ---- comments ------------------------------------------------------------------

  /**
   * A comment on the page (`anchor`, made on revision `rev`) or a reply in `threadId`; it also goes into the task's
   * conversation. Resolves once the host kept it; a lost or refused call rejects, and calling again with the same
   * `requestId` writes nothing twice.
   */
  async comment(input: { anchor?: CanvasAnchor; rev?: number; threadId?: string; body: string; requestId: string }): Promise<TaskPageCommentResult> {
    const { rev, ...rest } = input
    const result = await this.call<TaskPageCommentResult>('taskPage.comment', { canvasId: this.canvasId, rev: rev ?? this.detail()?.canvas.rev ?? this.rev(), ...rest }, input.requestId)
    if (!result?.ok) throw refusal(result, uiText('主機沒有收下這則留言'))
    const list = this.sentMessages.get(result.threadId) ?? []
    const message = { messageId: result.messageId, body: input.body.trim(), at: Date.now(), posted: result.posted }
    this.sentMessages.set(result.threadId, list.some(entry => entry.messageId === result.messageId) ? list.map(entry => entry.messageId === result.messageId ? { ...entry, posted: result.posted } : entry) : [...list, message])
    if (result.posted) this.unposted.delete(result.messageId)
    else this.unposted.set(result.messageId, async () => { await this.comment(input) })
    this.changed()
    void this.store.reread()
    return result
  }
  sent(threadId: string): SentMessage[] { return this.sentMessages.get(threadId) ?? [] }
  /** The way to post a kept comment again, for one this device sent. */
  repost(messageId: string) { return this.unposted.get(messageId) ?? null }
  resolved(threadId: string) { return this.resolving.has(threadId) }
  /** 已解決: the thread leaves the page (`canvas.removeThread`). */
  resolve(threadId: string) {
    this.resolving.add(threadId)
    this.failures.delete(`thread:${threadId}`)
    this.changed()
    const key = crypto.randomUUID()
    void this.run(async () => {
      try {
        await this.call('canvas.removeThread', { threadId }, key)
        void this.store.reread()
      } catch (error) {
        this.resolving.delete(threadId)
        this.fail(`thread:${threadId}`, error, () => this.resolve(threadId))
      } finally { this.changed() }
    })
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
        diagram.notice = msg`這張圖太大了（最多 ${DRAWING_LIMITS.elements} 個圖形、${DRAWING_LIMITS.bytes / 1024} KB），最近的改動沒有存下。`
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
          if (!(result && 'changed' in result && result.changed)) throw refusal(result, uiText('主機沒有存下這個變更'))
          // Someone else wrote meanwhile: read their version and lay this drawing on it.
          await this.readAtLeast(result.rev)
          if (!this.rebase(blockId, diagram)) throw new CallError(uiText('讀不到新版本，變更還在這台裝置上'), false)
          if (!diagram.local) return
        }
        throw new CallError(uiText('頁面一直在更新，變更還在這台裝置上'), false)
      } catch (error) {
        if (error instanceof CallError && error.definitive) {
          // Refused: the drawing goes back to what was last saved, so the same content is never sent again.
          diagram.notice = msg`主機沒有收下最近的改動（${error.message}），已回到上次存下的樣子。`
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
      if (diagram.local) diagram.notice = uiText('agent 重畫了這張圖，你剛才的改動沒有套上。')
      diagram.local = null
      diagram.base = null
      diagram.nodes = nodes; diagram.edges = edges
      diagram.changed.clear()
      diagram.sceneVersion++
    }
    diagram.project()
    return true
  }

  // ---- draw.io -----------------------------------------------------------------

  drawio(block: DrawioBlock, rev: number): DrawioSession {
    let drawio = this.drawios.get(block.id)
    if (!drawio) {
      const made = drawio = new Drawio(block, rev)
      this.drawios.set(block.id, made)
      made.adopted = this.adopt(made)
    }
    return drawio.view
  }
  /** One editor per diagram on this device: the first to attach holds it, another place shows it is edited there. */
  attachDrawio(blockId: string, port: DrawioPort, take = false): boolean {
    const drawio = this.drawios.get(blockId)
    if (!drawio) return false
    if (drawio.holder === port) return true
    if (drawio.holder && !take) return false
    drawio.holder = port
    drawio.ready = null
    drawio.project()
    this.changed()
    return true
  }
  detachDrawio(blockId: string, port: DrawioPort) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.holder !== port) return
    drawio.holder = null
    drawio.ready = null
    drawio.project()
    this.changed()
  }
  /** The holder's editor started: once the drafts of closed views are taken over, it loads the file with this device's unsaved changes. */
  async drawioReady(blockId: string, port: DrawioPort) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.holder !== port) return
    await drawio.adopted
    if (drawio.holder !== port) return
    drawio.ready = port
    this.load(drawio, drawio.held ?? drawio.local ?? drawio.base)
  }
  /** The editor loads `xml`; what it holds is compared with the last file the page can take, never a held one. */
  private load(drawio: Drawio, xml: string) {
    drawio.heldLoaded = xml === drawio.held
    // The held file was made in an editor on `shownFrom`: once corrected it is laid onto the newest saved file.
    if (drawio.heldLoaded) drawio.heldFrom ??= drawio.shownFrom || drawio.base
    else if (drawio.update?.waiting) drawio.update = { ...drawio.update, waiting: false }
    drawio.shown = drawio.known = drawio.heldLoaded ? drawio.local ?? drawio.base : xml
    drawio.shownFrom = drawio.base
    drawio.merging = false
    drawio.ready?.load(xml)
  }
  /** The editor's file after any change; saved once it rests. A save that only scrolled equals the saved file and saves nothing. */
  drawioAutosave(blockId: string, port: DrawioPort, xml: string) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.ready !== port) return
    const file = drawioOf(xml)
    if (file === null) return this.hold(drawio, xml)
    if (file === drawio.known) {
      // Undone back to what was last taken: nothing is held any more.
      if (drawio.held !== null) {
        drawio.held = drawio.heldFrom = null
        drawio.failure = null
        if (drawio.heldLoaded) this.load(drawio, drawio.local ?? drawio.base)
        this.keepDrawio(drawio); drawio.project(); this.changed(); this.absorb(drawio)
      }
      return
    }
    // A held file corrected: laid onto the saved file it was not made on. An editor that loaded the held file
    // loads the result, so it merges from a file the page knows again.
    const from = drawio.heldFrom, reload = drawio.heldLoaded
    const next = from === null || from === drawio.base ? file : mergeDrawio(from, file, drawio.base)
    for (const key of drawioMoved(drawio.known, next)) drawio.changed.add(key)
    drawio.known = file
    drawio.held = drawio.heldFrom = null
    if (next !== file || reload) this.load(drawio, next)
    this.drawioChanged(blockId, drawio, next)
    this.absorb(drawio)
  }
  /** A `.drawio` file chosen by the person (compressed pages already expanded) becomes the diagram. */
  importDrawio(blockId: string, xml: string): boolean {
    const drawio = this.drawios.get(blockId), file = drawioOf(xml)
    if (!drawio || file === null) return false
    for (const key of drawioMoved(drawio.local ?? drawio.base, file)) drawio.changed.add(key)
    // The file replaces the whole diagram, a held one with it.
    drawio.held = drawio.heldFrom = null
    if (drawio.ready) this.load(drawio, file)
    // An editor that loads the imported file merges newer versions into it from the saved file.
    drawio.shownFrom = drawio.base
    drawio.known = file
    this.drawioChanged(blockId, drawio, file)
    return true
  }
  /** The editor holds what the page cannot take: it stays here, shown as not saved and why, until changed into a file it can take or discarded. */
  private hold(drawio: Drawio, xml: string) {
    if (xml === drawio.held) return
    if (drawio.timer) { clearTimeout(drawio.timer); drawio.timer = null }
    drawio.held = xml
    drawio.failure = { message: drawioTrouble(xml) || uiText('編輯器傳來的內容讀不懂，最近的改動沒有存下。'), retry: null }
    this.keepDrawio(drawio)
    drawio.project()
    this.changed()
  }
  private drawioChanged(blockId: string, drawio: Drawio, file: string) {
    drawio.local = file === drawio.base ? null : file
    drawio.sent = false
    drawio.notice = ''
    drawio.failure = null
    this.keepDrawio(drawio)
    if (drawio.timer) clearTimeout(drawio.timer)
    drawio.timer = setTimeout(() => { drawio.timer = null; this.saveDrawio(blockId, drawio) }, SAVE_AFTER_MS)
    drawio.project()
    this.changed()
  }
  /** A message of the editor could not be handled: it says so; the editor's next change brings the whole file again. */
  drawioBroken(blockId: string, port: DrawioPort, error: unknown) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.holder !== port) return
    drawio.failure = { message: msg`編輯器的一次改動沒有處理好（${error instanceof Error ? error.message : String(error)}），可能沒有存下；再改一下會整份重新儲存。`, retry: null }
    drawio.project()
    this.changed()
  }
  /** draw.io finished a merge (or could not merge, and the editor loads the file anew). */
  drawioMerged(blockId: string, port: DrawioPort, failed: boolean) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.ready !== port || !drawio.merging) return
    drawio.merging = false
    if (failed) {
      // A held file stays in the editor, made on the file before this merge; it waits for its correction.
      if (drawio.held !== null) {
        drawio.heldFrom ??= drawio.mergingFrom
        if (drawio.update) drawio.update = { ...drawio.update, waiting: true }
      }
      this.load(drawio, drawio.held ?? drawio.local ?? drawio.base)
    } else if (drawio.shownFrom !== drawio.base) this.toEditor(drawio)
  }
  /**
   * Brings the saved file into the open editor with draw.io's own merge, one merge at a time. The editor
   * keeps what the person changed since its base, so it is sent the new file with the changes that editor
   * loaded unsaved laid on top; a cell both changed stays the person's.
   */
  private toEditor(drawio: Drawio) {
    if (!drawio.ready || drawio.merging || drawio.heldLoaded || drawio.shownFrom === drawio.base) return
    drawio.mergingFrom = drawio.shownFrom
    const incoming = drawio.shown === drawio.shownFrom ? drawio.base : mergeDrawio(drawio.shownFrom, drawio.shown, drawio.base)
    drawio.known = mergeDrawio(drawio.shown, drawio.known, incoming)
    drawio.shown = incoming
    drawio.shownFrom = drawio.base
    drawio.merging = true
    drawio.ready.merge(incoming)
  }
  /** A newer file came in: it shows in the editor with this device's unsaved changes kept, and the notice says what it changed. */
  private arrived(drawio: Drawio, before: string, fresh: string, rev: number) {
    drawio.baseRev = rev
    if (fresh === drawio.base) return
    const diff = diffDrawio(before, fresh), count = drawioChangeCount(diff)
    if (drawio.local) {
      drawio.local = mergeDrawio(drawio.base, drawio.local, fresh)
      if (drawio.local === fresh) drawio.local = null
    }
    drawio.base = fresh
    if (count) drawio.update = { count, lines: describeDrawioDiff(diff), waiting: drawio.heldLoaded }
    this.toEditor(drawio)
  }
  dismissDrawioUpdate(blockId: string) {
    const drawio = this.drawios.get(blockId)
    if (!drawio?.update) return
    drawio.update = null
    drawio.project()
    this.changed()
  }
  /** Saves the file as it is when its turn comes; the host merges it with versions written meanwhile. */
  private saveDrawio(blockId: string, drawio: Drawio) {
    drawio.failure = null
    void this.run(async () => {
      if (!drawio.local) return
      const trouble = drawioTrouble(drawio.local)
      if (trouble) {
        drawio.failure = { message: trouble, retry: null }
        drawio.project()
        this.changed()
        return
      }
      drawio.saving = true
      drawio.project()
      this.changed()
      const key = crypto.randomUUID()
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const sending = drawio.local!, baseRev = drawio.baseRev
          const result = await this.call<TaskPageEditResult>('taskPage.edit', { canvasId: this.canvasId, baseRev, blockId, op: { kind: 'drawio', xml: sending } }, attempt ? crypto.randomUUID() : key)
          if (result?.ok) {
            // The page holds `merged` (this file merged with versions written since `baseRev`), else exactly this file.
            const stored = result.merged === undefined ? sending : drawioOf(result.merged) ?? sending
            if (drawio.local === sending) drawio.local = null
            drawio.base = sending
            this.arrived(drawio, sending, stored, result.rev)
            this.acked(baseRev, result.rev, result.wrote, drawio)
            return
          }
          if (!(result && 'changed' in result && result.changed)) throw refusal(result, uiText('主機沒有存下這個變更'))
          // The page no longer holds this diagram at that revision: read the newest and save on it.
          await this.readAtLeast(result.rev)
          if (!this.bringIn(blockId, drawio)) throw new CallError(uiText('讀不到新版本，變更還在這台裝置上'), false)
          if (!drawio.local) return
        }
        throw new CallError(uiText('頁面一直在更新，變更還在這台裝置上'), false)
      } catch (error) {
        const retry = () => { this.saveDrawio(blockId, drawio); drawio.project(); this.changed() }
        drawio.failure = error instanceof CallError && error.definitive
          ? { message: msg`主機沒有收下最近的改動（${error.message}），改動還在這台裝置上。`, retry }
          : { message: failureText(error), retry }
      } finally {
        drawio.saving = false
        this.keepDrawio(drawio)
        drawio.project()
        this.changed()
        this.absorb(drawio)
      }
    })
  }
  /** 改回上次存下的: drops what this device could not save and has the editor load the saved file. */
  discardDrawio(blockId: string) {
    const drawio = this.drawios.get(blockId)
    if (!drawio || drawio.saving) return
    if (drawio.timer) { clearTimeout(drawio.timer); drawio.timer = null }
    drawio.local = drawio.held = drawio.heldFrom = null
    drawio.failure = null
    drawio.changed.clear()
    this.load(drawio, drawio.base)
    this.keepDrawio(drawio)
    drawio.project()
    this.changed()
    this.absorb(drawio)
  }
  /** Drafts of one diagram, by view: `prefix + window + '/' + session`, the form the host takes over from closed views. */
  private draftPrefix(blockId: string) { return `drawio:${encodeURIComponent(this.canvasId)}/${encodeURIComponent(blockId)}/` }
  /** What this view has not saved is kept in the device's storage under its own key, so a reload finds it and another view's draft stays. */
  private keepDrawio(drawio: Drawio) {
    const xml = drawio.held ?? drawio.local
    drawio.keep = xml === null ? null : JSON.stringify({ baseRev: drawio.baseRev, base: drawio.held !== null ? drawio.heldFrom ?? drawio.base : drawio.base, xml })
    void this.persist(drawio)
  }
  /**
   * Writes the draft until storage holds the newest one, removing the drafts of closed views it took in with
   * the same write. Only a confirmed write counts as kept; a refused one is shown, and a retry (or the next
   * change) writes again.
   */
  private async persist(drawio: Drawio) {
    if (drawio.persisting) return
    drawio.persisting = true
    const before = drawio.keepFailure
    try {
      while (drawio.keep !== drawio.kept || drawio.absorbed.length) {
        const value = drawio.keep, gone = [...drawio.absorbed]
        this.window ??= Promise.resolve().then(() => bridge.draftWindow()).then((window: { id: string }) => window.id)
        const key = this.draftPrefix(drawio.id) + await this.window.catch(error => { this.window = null; throw error }) + '/' + drawio.session
        await bridge.setDrafts({ ...Object.fromEntries(gone.map(name => [name, null])), [key]: value })
        drawio.kept = value
        drawio.absorbed = drawio.absorbed.filter(name => !gone.includes(name))
      }
      drawio.keepFailure = null
    } catch (error) {
      const retry = drawio.failure?.retry, reason = error instanceof Error ? error.message : String(error)
      drawio.keepFailure = {
        message: drawio.keep === null
          ? msg`這台裝置沒有刪掉已不需要的改動（${reason}），重新整理前請再試一次，否則下次開啟時它會回來。`
          : msg`這台裝置沒有存下還沒儲存的改動（${reason}），重新整理前請再試一次。`,
        retry: () => { void this.persist(drawio); retry?.() }
      }
    } finally {
      drawio.persisting = false
      if (drawio.keepFailure !== before) { drawio.project(); this.changed() }
    }
  }
  /**
   * Takes over the drafts closed views left of this diagram; a draft of a view still open stays that view's.
   * A refused take leaves them in storage under the closed view: shown as not saved, and 再試一次 takes them again.
   */
  private async adopt(drawio: Drawio) {
    try {
      const found: unknown = await bridge.takeDrafts(this.draftPrefix(drawio.id))
      if (found && typeof found === 'object') for (const [key, raw] of Object.entries(found)) if (typeof raw === 'string' && !drawio.pending.some(([name]) => name === key)) drawio.pending.push([key, raw])
      drawio.takeFailure = null
    } catch (error) {
      const retry = () => {
        if (drawio.takeFailure?.retry !== retry) return
        drawio.takeFailure = { ...drawio.takeFailure, retry: null }
        drawio.project(); this.changed()
        drawio.adopted = this.adopt(drawio)
      }
      drawio.takeFailure = { message: msg`這台裝置上有之前關掉的畫面沒存的改動，這次沒能接手（${error instanceof Error ? error.message : String(error)}），它們還留在裝置上，編輯器先顯示上次存下的圖；請再試一次。`, retry }
    }
    drawio.project()
    this.changed()
    this.absorb(drawio)
  }
  /**
   * Lays the drafts taken over onto the file one by one, as the person's side, then saves. Drafts taken together
   * are laid on together; ones taken while this view has changes not saved wait until those are saved, so a
   * cell both changed keeps one version in the page history. A draft is removed from storage only with the
   * write that keeps its content in this view's own draft. One that cannot be saved (or a merge that would not
   * be) is held: the editor shows it all, and it is saved once corrected; the drafts after it wait.
   */
  private absorb(drawio: Drawio) {
    let took = false
    while (drawio.held === null && drawio.pending.length && (drawio.local === null || took)) {
      const [key, raw] = drawio.pending[0]
      let stored: { base?: unknown; xml?: unknown } | null = null
      try { stored = JSON.parse(raw) } catch { /* unreadable: dropped below */ }
      const xml = stored?.xml, from = typeof stored?.base === 'string' ? drawioOf(stored.base) : null
      const file = typeof xml === 'string' ? drawioOf(xml) : null
      if (typeof xml === 'string' && file === null && drawio.local !== null) break
      const now = drawio.local ?? drawio.base
      let next: string | null = null
      if (typeof xml === 'string') {
        try {
          next = file === null ? xml : from === now ? file : mergeDrawio(from ?? drawio.base, file, now)
        } catch (error) {
          // Not laid on: it stays taken and in storage; 再試一次 lays it on again.
          drawio.failure = { message: msg`之前關掉的畫面留下的改動沒能併入（${error instanceof Error ? error.message : String(error)}），它還留在這台裝置上。`, retry: () => { drawio.failure = null; this.absorb(drawio); drawio.project(); this.changed() } }
          drawio.project(); this.changed()
          break
        }
      }
      took = true
      if (next !== null && next !== now) {
        if (file === null || drawioTrouble(next)) {
          // The draft (or what it makes with the file) cannot be saved: the editor shows all of it until it is corrected.
          drawio.heldFrom = file === null ? from : drawio.base
          this.hold(drawio, next)
          if (drawio.ready) this.load(drawio, next)
        } else {
          for (const moved of drawioMoved(now, next)) drawio.changed.add(moved)
          if (drawio.ready) this.load(drawio, next)
          drawio.known = next
          this.drawioChanged(drawio.id, drawio, next)
        }
      }
      // Its content is in this view's draft now: the next write keeps that and removes the source together.
      drawio.pending.shift()
      drawio.absorbed.push(key)
    }
    if (took) this.keepDrawio(drawio)
  }
  /** Moves a draw.io diagram onto the newest read. True when it moved. */
  private bringIn(blockId: string, drawio: Drawio): boolean {
    const detail = this.detail()
    if (!detail || detail.canvas.rev <= drawio.baseRev) return false
    const block = findBlock(detail.doc.blocks, blockId)
    const fresh = block?.type === 'drawio' ? drawioOf(block.xml) : null
    if (fresh === null) return false
    this.arrived(drawio, drawio.base, fresh, detail.canvas.rev)
    this.keepDrawio(drawio)
    drawio.project()
    return true
  }

  // ---- handover ----------------------------------------------------------------

  private edited(blockId: string): Diagram | Drawio | undefined { return this.diagrams.get(blockId) ?? this.drawios.get(blockId) }
  /**
   * 交給 agent is offered while this device has edits not handed over, or the host counts revisions of
   * the person not handed over (after a reload, or from another device) newer than the last handover here.
   */
  handover(blockId: string): number {
    const diagram = this.edited(blockId), detail = this.detail()
    if (!diagram) return 0
    if (diagram.changed.size) return diagram.changed.size
    const covered = diagram.sentRev !== null && (detail?.canvas.rev ?? 0) <= diagram.sentRev
    return covered ? 0 : detail?.handover?.[blockId]?.pending ?? 0
  }
  /** Once the saves are in, the host posts one message in the task's conversation with what the person changed. */
  async sendEdits(blockId: string) {
    const diagram = this.edited(blockId)
    if (!diagram || diagram.sending) return
    diagram.sending = true
    diagram.failure = null
    diagram.project()
    this.changed()
    try {
      // A change still resting is saved now.
      if (diagram.timer) {
        clearTimeout(diagram.timer); diagram.timer = null
        if (diagram instanceof Drawio) this.saveDrawio(blockId, diagram)
        else this.save(blockId, diagram)
      }
      await this.flushed()
      if (diagram.failure || diagram.local) return
      const handed = new Set(diagram.changed)
      const result = await this.call<TaskPageSendEditsResult>('taskPage.sendEdits', { canvasId: this.canvasId, blockId }, crypto.randomUUID())
      if (!result?.ok) throw refusal(result, uiText('沒有交出去'))
      if (!result.posted) throw new CallError(uiText('變更已記下，對話裡的訊息沒有送出。'), true)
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
