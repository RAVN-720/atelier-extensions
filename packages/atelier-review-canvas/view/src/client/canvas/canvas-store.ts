import { readConfirmed, saveConfirmed, trackRead } from '../../../../../../view-ui/confirmed'
import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, getLocale } from '../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { hostRequest } from '../../../bridge'
import type { CanvasAnchor, CanvasHost, CanvasChanged, CanvasDetail, CanvasImage, CanvasList, CanvasSummary, CanvasTaskDecision } from '../../shared/contracts/canvas'
import { pageWith } from '../../shared/canvas-doc'
import type { ScreenCommentsApi, ScreenComment } from '../screens/screen-comments'
import { shareStructure } from '../structural-share'
import { CallError, isUnavailable, plainFailure, type WorkspaceClient } from '../transport'
import { uploadCrop } from './canvas-crop'
import { hasLocal, localKey, readLocal, writeLocal, type LocalRow } from './canvas-db'
import { anchorImage, asideSlot, draftKey, itemCounts, hasDraftBody, hasWords, madeItem, needsOwnComment, openItems, pageAnchor, pageOf, pageSlot, projectDetail, reconcile, relocate, sectionAnchor, slotPage, tooLong, wholePage, unsentWords, writeOf, type CanvasDraft, type CanvasOp, type CanvasWrite, type DraftTarget, type Unsent, type WordOp } from './canvas-model'

/** The decision a person's step offers, registered by the task's decision card. */
export interface CanvasChoice { key: string; label: string; primary: boolean; refused: boolean; returns: boolean }
export interface CanvasDecisionHandle {
  visitId: string; choices: CanvasChoice[]; locked: boolean; busy: boolean; error: string; feedback: string
  /** A press outside the sheet; null asks with every choice. */
  choose: (key: string | null) => void
  /** A press in the sheet, with what it listed (`sheetKeys`). */
  send: (key: string, listed: ReadonlySet<string>) => void
  /** Goes without the canvas: what is on it stays there. */
  sendWithout: (key: string) => void
  addFeedback: (text: string) => void
}
export interface CanvasView { canvasId: string; pageId: string | null; /** Brought into view on a page with several. */ sectionId?: string | null; mode: 'auto' | 'pages'; from: HTMLElement | null; seq: number }

/** What the screens read; a new object only when something in it changed. */
export interface CanvasState {
  list: CanvasList | null
  // Display only. Cached documents cannot settle operations or approve a decision.
  previews?: Record<string, CanvasDetail>
  /** off: this host has no canvases (an older version, or switched off there). unknown: not answered yet. */
  host: 'unknown' | 'on' | 'off'
  /** Canvases that can be shown, with pending writes on top. */
  details: Record<string, CanvasDetail>
  drafts: Record<string, CanvasDraft[]>
  ops: Record<string, CanvasOp[]>
  /** Comments of the old report viewer that have no place on these canvases. */
  stray: ScreenComment[]
  /** Reads failing in a row, and the last answer of each canvas that could not be read. */
  failures: number
  /** Why the last read of the list failed. */
  listError: string
  detailErrors: Record<string, string>
  /** A refused command that carries no words (拿掉, 放回, 可以, 刪除). */
  notice: string
  view: CanvasView | null
  /** The send sheet: the choice it confirms, or every choice. */
  sheet: { key: string | null } | null
  /** Pages that changed after they were looked at; a refused decision names them until they are looked at. */
  changed: CanvasChanged[]
  /** The visit whose decision was refused over the canvas, until everything it carries has been read again. */
  recheck: string | null
  /** The decision on its way, or why it did not go. */
  press: { visitId: string; busy: boolean; error: string }
  decision: CanvasDecisionHandle | null
  /** The task detail that shows the viewer and the sheet; 0 while none does. */
  shownBy: number
  /** A composer is recording or transcribing: its screen stays mounted until the words are in. */
  voice: boolean
  decisionDraftVersion: number
}

const IDLE = { visitId: '', busy: false, error: '' }
const EMPTY: CanvasState = { list: null, host: 'unknown', details: {}, drafts: {}, ops: {}, stray: [], failures: 0, listError: '', detailErrors: {}, notice: '', view: null, sheet: null, changed: [], recheck: null, press: IDLE, shownBy: 0, decision: null, voice: false, decisionDraftVersion: 0 }
const asError = (error: unknown) => error instanceof Error ? error : new Error(String(error))
const ROUTE: Record<CanvasWrite['kind'], string> = { choose: 'canvas.choose', restoreEdit: 'canvas.restoreEdit', outcome: 'canvas.resolveOutcome', comment: 'canvas.comment', reply: 'canvas.reply', edit: 'canvas.editMessage', reopen: 'canvas.reopenItem',
  remove: 'canvas.removeThread', drop: 'canvas.dropItem', restore: 'canvas.restoreItem', verify: 'canvas.verifyItem' }
const LEFT_BEHIND = '上次離開前沒有送到主機。'
/** This device's storage may never answer (a blocked database); the words typed since are in memory. */
const LOCAL_TIMEOUT_MS = 2000
const within = <T,>(work: Promise<T>, fallback: T): Promise<T> => new Promise(resolve => {
  const timer = setTimeout(() => resolve(fallback), LOCAL_TIMEOUT_MS)
  const finish = (value: T) => { clearTimeout(timer); resolve(value) }
  work.then(finish, () => finish(fallback))
})
/** A host without canvases is asked again this much later; until then decisions go as they always did. */
const OFF_RETRY_MS = 5 * 60_000
const STORES_KEPT = 24

type Notes = Pick<ScreenCommentsApi, 'current' | 'clear' | 'remove'>
export type Place = { canvasId: string; anchor: CanvasAnchor; anchorRev: number; image: CanvasImage | null }

/**
 * One task's canvases on one daemon: confirmed reads (stale-while-revalidate),
 * this device's pending writes and typed text, and what the viewer, the panel
 * and the decision card share. Lives outside React so a remount keeps it.
 */
export class CanvasStore {
  private state = EMPTY
  private readonly listeners = new Set<() => void>()
  /** The last read of each canvas, and when it started. */
  private readonly confirmed = new Map<string, { detail: CanvasDetail; seq: number }>()
  private readonly wanted = new Set<string>()
  private readonly shown = new Map<string, { rev: number; visitId: string | null; source: boolean; decisions: string[] }>()
  private readonly numbers = new Map<string, number>()
  /** Pages looked at on this device; the daemon keeps them without a new revision, so no read brings them back. */
  private readonly seen = new Map<string, Record<string, number>>()
  /** Threads opened on this device, by canvas then thread: the newest message shown when it was opened. */
  private readonly threadSeen = new Map<string, Record<string, number>>()
  /** Rows this window stored, by key: what it may update or delete. */
  private readonly rows = new Map<string, { key: string[]; row: LocalRow }>()
  /** Writes of a row this device stored earlier: posted only when no other window dealt with it meanwhile. */
  private readonly stillThere = new Map<string, Promise<boolean>>()
  /** Frees the queue from the picture of a write that was given up. */
  private readonly givenUp = new Map<string, () => void>()
  private notes: Notes | null = null
  private readonly strays = new Map<string, { notes: Notes; list: ScreenComment[] }>()
  private local: Promise<void> | null = null
  private readonly localWaiters = new Set<() => void>()
  private localDone = false
  private queue: Promise<void> = Promise.resolve()
  private reading: Promise<Error | null> | null = null
  private next: Promise<Error | null> | null = null
  private offUntil = 0
  private seq = 0
  private viewSeq = 0
  /** Decisions are pressed one at a time, whatever is mounted. */
  private pressing = false
  /** The task details on screen, the one on top last. */
  private hosts: number[] = []
  private visits = 0
  /** Decision cards on screen, by the visit they decide. */
  private readonly cards = new Map<string, number>()
  private sheetVisit = ''

  readonly taskId: string
  readonly canvasHost: CanvasHost
  constructor(public client: WorkspaceClient, host: string | CanvasHost) {
    this.canvasHost = typeof host === 'string' ? { kind: 'task', id: host } : host
    this.taskId = this.canvasHost.kind === 'task' ? this.canvasHost.id : JSON.stringify([this.canvasHost.kind, this.canvasHost.id])
    this.decisionPending++
    this.decisionRestore = hostRequest('decisionDraftsRead', this.scope).then((raw: string) => { const restored = JSON.parse(raw); for (const [id, value] of this.restoredEdits) { if (value === null) delete restored[id]; else restored[id] = value }; this.decisionWords = restored }).catch((error: unknown) => { this.decisionStorageFailed = true; throw error }).finally(() => { this.decisionPending--; this.set({ decisionDraftVersion: this.state.decisionDraftVersion + 1 }) })
    this.decisionWrite = this.decisionRestore.catch(() => {})
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  get = () => this.state
  private set(patch: Partial<CanvasState>) {
    if ((Object.keys(patch) as Array<keyof CanvasState>).every(key => Object.is(this.state[key], patch[key]))) return
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }
  /** Nothing on screen reads it and no words are in it. */
  /** A draft read still on its way does not keep a store: the next one reads the same drafts again. A write does, until it lands. */
  get idle() { return !this.listeners.size && !this.unsent().length && !this.decisionWriting && !this.decisionStorageFailed && !Object.keys(this.decisionWords).length }

  // ---- reads ----------------------------------------------------------------

  /** Read the list, then every wanted canvas whose content may have changed. Overlapping calls join; null is a complete read. */
  refresh = (): Promise<Error | null> => {
    if (this.offUntil > Date.now()) return Promise.resolve(null)
    if (!this.reading) return this.start()
    void this.reread()
    return this.reading
  }
  private start(): Promise<Error | null> { return this.reading = this.read().finally(() => { this.reading = null }) }
  /** A read that starts after this call: one for everyone who asks meanwhile, never beside another. */
  reread(): Promise<Error | null> {
    return this.next ??= Promise.resolve().then(async () => {
      while (this.reading) await this.reading
      this.next = null
      return this.start()
    })
  }

  private async restoreList(key: unknown) {
    const list = await readConfirmed<CanvasList>(key)
    if (this.state.list || this.state.host !== 'unknown' || !Array.isArray(list?.canvases) || typeof list.revision !== 'string') return
    this.set({ list })
    for (const id of this.wanted) void this.restoreDetail(id)
  }

  private async restoreDetail(id: string) {
    const detail = await readConfirmed<CanvasDetail>(['canvas.get', this.scope, id])
    if (this.state.host === 'off' || this.state.details[id] || this.state.detailErrors[id] || !this.state.list?.canvases.some(c => c.id === id)) return
    const listed = this.state.list.canvases.find(c => c.id === id)
    if (!listed || detail?.canvas?.id !== id || detail.canvas.kind !== listed.kind || !detail.doc || !Array.isArray(detail.threads)) return
    this.set({ previews: { ...this.state.previews, [id]: detail } })
  }

  private async read(): Promise<Error | null> {
    const seq = ++this.seq
    void this.loadLocal()
    const key = ['canvas.list', this.scope]
    if (seq === 1) void this.restoreList(key)
    let list: CanvasList
    // A task's list asks for every kind of page (docs/task-pages.md); other hosts show canvases only.
    try {
      list = await trackRead(new Promise<CanvasList>(resolve => resolve(this.client.call<CanvasList>('canvas.list', this.canvasHost.kind === 'task' ? { taskId: this.canvasHost.id, kinds: true } : { host: this.canvasHost }))), key)
      // A host that answers something else does not know the question.
      if (!list || !Array.isArray(list.canvases) || typeof list.revision !== 'string') throw new CallError('canvas.list', true, 'canvas_off')
    } catch (error) {
      if (!isUnavailable(error)) { this.set({ failures: this.state.failures + 1, listError: plainFailure(error) }); return asError(error) }
      this.offUntil = Date.now() + OFF_RETRY_MS
      saveConfirmed(key, null)
      this.set({ host: 'off', list: null, previews: {}, failures: 0, listError: '' })
      return null
    }
    this.offUntil = 0
    const present = (id: string) => list.canvases.some(canvas => canvas.id === id)
    // A canvas that can no longer be listed cannot be looked at either.
    const changed = this.state.changed.every(entry => present(entry.canvasId)) ? this.state.changed : this.state.changed.filter(entry => present(entry.canvasId))
    if (this.state.list?.revision !== list.revision) saveConfirmed(key, list)
    this.set({ host: 'on', list: shareStructure(this.state.list, list), listError: '', changed })
    for (const canvas of list.canvases) if (canvas.decisionVisitId || canvas.counts.open) this.wanted.add(canvas.id)
    const stale = [...this.wanted].filter(id => present(id) && (!this.upToDate(id) || (this.state.ops[id] ?? []).some(op => op.state === 'acked')))
    let failed: Error | null = null, lost = false
    await Promise.all(stale.map(async id => {
      try {
        const detailKey = ['canvas.get', this.scope, id]
        const detail = await trackRead(this.client.call<CanvasDetail>('canvas.get', { canvasId: id }), detailKey)
        if (!detail?.doc || !Array.isArray(detail.threads)) throw new Error(uiText('讀不到畫布的內容'))
        // Executable HTML and opaque extension outputs always require a fresh response.
        if ([undefined, null, 'canvas', 'doc', 'blocks'].includes(detail.canvas.kind)) saveConfirmed(detailKey, detail)
        this.confirmed.set(id, { detail: shareStructure(this.confirmed.get(id)?.detail ?? this.state.previews?.[id], detail), seq })
        if (this.state.previews?.[id]) {
          const { [id]: _, ...previews } = this.state.previews
          this.settleOps(id)
          this.set({ previews })
        } else this.settleOps(id)
        if (this.state.detailErrors[id]) { const { [id]: _, ...rest } = this.state.detailErrors; this.set({ detailErrors: rest }) }
      } catch (error) {
        failed = asError(error)
        lost ||= !(error instanceof CallError && error.definitive)
        if (error instanceof CallError && error.definitive) {
          saveConfirmed(['canvas.get', this.scope, id], null)
          this.set({ detailErrors: { ...this.state.detailErrors, [id]: plainFailure(error) } })
        }
      }
    }))
    // A canvas the host cannot read is no lost connection.
    this.set({ failures: lost ? this.state.failures + 1 : 0, ...(this.state.recheck && !this.carriedError(this.state.recheck) ? { recheck: null } : {}) })
    this.afterRead?.()
    return failed
  }
  /**
   * Read at the list's own revision. A doc, html or ext page has no threads: it is up to
   * date while the list shows the same revision and version of it, so a write elsewhere on
   * the task (a comment on a canvas) does not read its body (up to 2 MB of HTML) again.
   */
  upToDate = (id: string) => {
    const detail = this.confirmed.get(id)?.detail
    if (!detail) return false
    if (detail.revision === this.state.list?.revision) return true
    const listed = this.state.list?.canvases.find(canvas => canvas.id === id)
    return !!listed && (listed.kind ?? 'canvas') !== 'canvas' && listed.version !== undefined
      && listed.rev === detail.canvas.rev && listed.version === detail.canvas.version
  }

  /** Read a canvas that is about to be shown. */
  open(id: string) {
    if (this.state.list && !this.wanted.has(id) && !this.confirmed.has(id)) void this.restoreDetail(id)
    this.wanted.add(id)
    if (!this.confirmed.has(id)) void this.refresh()
  }

  private project(id: string) {
    const confirmed = this.confirmed.get(id)?.detail
    if (!confirmed) return
    const marks = this.seen.get(id), seen = marks ? { ...confirmed.seen, ...Object.fromEntries(Object.entries(marks).map(([page, rev]) => [page, Math.max(rev, confirmed.seen[page] ?? 0)])) } : confirmed.seen
    const opened = this.threadSeen.get(id)
    const threads = opened ? confirmed.threads.map(thread => (opened[thread.id] ?? 0) > (thread.seenAt ?? Infinity) ? { ...thread, seenAt: opened[thread.id] } : thread) : confirmed.threads
    const previous = this.state.details[id]
    const next = shareStructure(previous, projectDetail({ ...confirmed, seen, threads, canvas: { ...confirmed.canvas, counts: itemCounts(threads) } }, this.state.ops[id] ?? []))
    if (next !== previous) this.set({ details: { ...this.state.details, [id]: next } })
  }

  /** This visit's canvases, unowned open feedback, and unowned source pages explicitly viewed for this decision. */
  carried(visitId: string): CanvasSummary[] {
    if (this.state.host !== 'on') return []
    return (this.state.list?.canvases ?? []).filter(canvas => canvas.decisionVisitId === visitId || (canvas.decisionVisitId === null && (this.openIn(canvas) > 0 || this.sourceShownFor(canvas.id, visitId))))
  }
  private sourceShownFor(id: string, visitId: string): boolean {
    const shown = this.shown.get(id)
    return !!shown?.source && shown.decisions.includes(visitId)
  }
  private openIn = (canvas: CanvasSummary) => this.state.details[canvas.id] ? openItems(this.state.details[canvas.id].threads) : canvas.counts.open
  openCount(visitId: string): number { return this.carried(visitId).reduce((total, canvas) => total + this.openIn(canvas), 0) }
  /** The open items of what a decision carries, as the sheet lists them. */
  openIds(visitId: string): string[] {
    return this.carried(visitId).flatMap(canvas => (this.state.details[canvas.id]?.threads ?? []).flatMap(thread => thread.items.filter(item => item.state === 'open').map(item => item.id)))
  }
  private carriedError(visitId: string): string {
    return this.carried(visitId).flatMap(canvas => this.state.detailErrors[canvas.id] ?? [])[0] ?? ''
  }
  /** What a decision of this visit carries cannot be shown: being read (an empty reason), or why it could not be. */
  unreadable(visitId: string): { reason: string } | null {
    const missing = this.carried(visitId).some(canvas => !this.state.details[canvas.id])
    return missing || this.state.recheck === visitId ? { reason: this.state.listError || this.carriedError(visitId) } : null
  }
  /** Every word of the user that the daemon does not have. */
  unsent(): Unsent[] {
    const { ops, drafts, stray } = this.state
    return [...new Set([...Object.keys(ops), ...Object.keys(drafts)])].flatMap(id => unsentWords(id, ops[id] ?? [], drafts[id] ?? []))
      .concat(stray.map(comment => ({ key: `local:${comment.id}`, canvasId: '', pageId: '', text: comment.text, error: '', op: null, draft: null })))
  }

  /** Names where they are, so the rows can be found. */
  unsentMessage(): string {
    const words = this.unsent()
    const places = [...new Set(words.map(word => { const detail = this.state.details[word.canvasId]; return [detail?.canvas.title, detail && pageWith(detail.doc, word.pageId)?.title].filter(Boolean).join(' · ') }))].filter(Boolean)
    return msg`有 ${words.length} 則意見沒有送到主機${places.length ? `（${places.slice(0, 3).join('、')}${places.length > 3 ? getLocale() === 'en' ? '…' : ' 等' : ''}）` : ''}，請先重試或捨棄。`
  }

  // ---- local text -------------------------------------------------------------

  /** Decision edits stay on this device and must be resolved before any stage decision. */
  private decisionWords: Record<string, { text: string; original?: CanvasTaskDecision }> = {}
  private decisionStorageFailed = false
  private get decisionDraftKey() { return `atelier.canvas.decisions:${this.scope}` }
  private decisionDraftRevision = 0
  private restoredEdits = new Map<string, { text: string; original?: CanvasTaskDecision } | null>()
  private decisionRestore: Promise<void> = Promise.resolve()
  private decisionWrite = Promise.resolve()
  private decisionPending = 0
  private decisionWriting = 0
  private decisionDrafts() { return { ...this.decisionWords } }
  decisionDraft(id: string): string | null { return this.decisionDrafts()[id]?.text ?? null }
  saveDecisionDraft(id: string, text: string | null, original?: CanvasTaskDecision) {
    const drafts = this.decisionDrafts()
    if (text === null) delete drafts[id]; else drafts[id] = { text, original: drafts[id]?.original ?? original }
    this.decisionWords = drafts
    this.restoredEdits.set(id, drafts[id] ?? null)
    this.decisionDraftRevision++; this.decisionPending++; this.decisionWriting++
    this.decisionWrite = this.decisionWrite.catch(() => {}).then(() => this.decisionRestore).then(() => hostRequest('decisionDraftsWrite', { id, draft: drafts[id] ?? null, scope: this.scope })).then(() => { this.decisionStorageFailed = false }, () => { this.decisionStorageFailed = true }).finally(() => { this.decisionPending--; this.decisionWriting--; this.set({ decisionDraftVersion: this.state.decisionDraftVersion + 1 }) })
    this.set({ decisionDraftVersion: this.state.decisionDraftVersion + 1 })
  }
  /** Draft identity survives every successor and deletion; the current record is shown alongside it. */
  decisionEdits(detail: CanvasDetail): Array<{ id: string; original?: CanvasTaskDecision; current: CanvasTaskDecision | null; restoreId: string; text: string }> {
    const decisions = detail.decisions ?? []
    // Older daemons expose only live rows. New hosts also link through removed ancestors.
    const successors = new Map(decisions.filter(entry => entry.supersededBy).map(entry => [entry.id, entry.supersededBy!]))
    for (const [id, next] of Object.entries(detail.decisionSuccessors ?? {})) successors.set(id, next)
    return Object.entries(this.decisionDrafts()).flatMap(([id, draft]) => {
      const original = draft.original ?? decisions.find(entry => entry.id === id)
      if (original?.scope === 'canvas' && original.canvasId !== detail.canvas.id) return []
      let restoreId = id
      const visited = new Set<string>()
      while (successors.has(restoreId) && !visited.has(restoreId)) {
        visited.add(restoreId); restoreId = successors.get(restoreId)!
      }
      const current = decisions.find(entry => entry.id === restoreId)
      return [{ id, original, current: current && !successors.has(restoreId) ? current : null, restoreId, text: draft.text }]
    })
  }
  decisionDraftError() {
    if (this.decisionPending) return uiText('草稿尚未儲存，請稍後再送出。')
    if (this.decisionStorageFailed) return uiText('草稿尚未儲存，請保留畫面並重試。')
    const draft = Object.values(this.decisionDrafts())[0]
    return draft ? msg`決定紀錄「${draft.text.slice(0, 60)}」尚未儲存，請先儲存或捨棄草稿。` : ''
  }
  outcomeError() {
    const choice = this.unsent().find(word => (word.op?.kind === 'choose' || word.op?.kind === 'outcome' || word.op?.kind === 'restoreEdit'))
    return choice ? msg`選擇「${choice.text}」尚未確認送達，請等候完成；失敗時請重試或捨棄。` : ''
  }
  choose(detail: CanvasDetail, proposalId: string, optionIds: string[]): string {
    const id = detail.canvas.id
    if (this.pressing || this.state.voice) return uiText('請先完成目前的操作。')
    if (this.unsent().length || this.decisionDraftError()) return uiText('還有未送出的文字，請先送出或捨棄，再確認選擇。')
    if (detail.canvas.version === undefined) return uiText('主機需要更新後才能確認選擇。')
    if (this.state.details[id]?.canvas.rev !== detail.canvas.rev || this.state.details[id]?.canvas.version !== detail.canvas.version) return uiText('畫布已有更新，請先檢視新版再選擇。')
    if (Object.values(this.state.ops).some(ops => ops.length)) return uiText('請等候目前的變更確認送達。')
    const proposal = detail.doc.proposals?.find(entry => entry.id === proposalId)
    const options = proposal?.options.filter(option => optionIds.includes(option.id)) ?? []
    if (!proposal || !options.length || options.length !== optionIds.length || (!proposal.multiple && options.length !== 1)) return uiText('請選擇有效的選項。')
    if (detail.selections?.some(selection => selection.proposalId === proposalId && selection.rev === detail.canvas.rev)) return uiText('這個提案已經選定。')
    this.write(id, { kind: 'choose', threadId: '', messageId: '', body: options.map(option => option.label).join('、'), proposalId, optionIds: [...optionIds], canvasVersion: detail.canvas.version,
      canvasRevisions: { [id]: detail.canvas.rev }, canvasItems: detail.threads.flatMap(thread => thread.items.filter(item => item.state === 'open').map(item => item.id)) })
    return ''
  }
  restoreEdit(canvasId: string, editId: string, expectedVersion: number) {
    if (this.pressing || this.state.ops[canvasId]?.some(op => op.kind === 'restoreEdit' && op.editId === editId)) return
    const edit = this.state.details[canvasId]?.edits?.find(entry => entry.id === editId)
    if (!edit || edit.restoredBy) return
    this.write(canvasId, { kind: 'restoreEdit', threadId: '', messageId: editId, editId, expectedVersion, body: msg`還原「${edit.after.title}」這次修改` }, edit.pageId)
  }
  chooseOutcome(messageId: string, outcomeId: string, choice: string) {
    if (this.pressing) return
    for (const [id, detail] of Object.entries(this.state.details)) {
      const thread = detail.threads.find(thread => thread.messages.some(message => message.id === messageId))
      if (!thread) continue
      if (this.state.ops[id]?.some(op => op.kind === 'outcome' && op.messageId === messageId && op.outcomeId === outcomeId)) return
      this.write(id, { kind: 'outcome', threadId: thread.id, messageId, outcomeId, body: choice }, thread.anchor.pageId)
      return
    }
  }
  private get scope() { return JSON.stringify([(this.client as Partial<WorkspaceClient>).connection?.url ?? '', ...(this.canvasHost.kind === 'task' ? [this.canvasHost.id] : [this.canvasHost.kind, this.canvasHost.id])]) }
  /** What this device typed for the task before, back from its storage. Never waits long for it. */
  // A blocked read never settles. Attach one handler per store and remove
  // each caller as its own deadline expires, even if storage stays blocked.
  localReady = (): Promise<void> => {
    if (this.localDone) return Promise.resolve()
    void this.loadLocal()
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); this.localWaiters.delete(finish); resolve() }
      const timer = setTimeout(finish, LOCAL_TIMEOUT_MS)
      this.localWaiters.add(finish)
    })
  }
  private loadLocal(): Promise<void> {
    return this.local ??= readLocal(this.scope).then(rows => { for (const row of rows) this.restore(row) }).catch(() => {}).then(() => {
      this.localDone = true
      for (const finish of this.localWaiters) finish()
    })
  }
  private restore(row: LocalRow) {
    const id = row.canvasId
    // Stored as it is here, so restoring writes nothing.
    const keep = (own: string, kept: LocalRow) => { const key = localKey(this.scope, id, own); this.rows.set(JSON.stringify(key), { key, row: kept }) }
    const draft = row.draft
    if (draft && !(this.state.drafts[id] ?? []).some(entry => entry.id === draft.id)) {
      keep(draft.id, row)
      // Written in again before this one was back: both stay.
      if (hasDraftBody(draft)) this.setDrafts(id, drafts => [...drafts, { ...draft, slot: this.draft(id, draft.slot) ? asideSlot({ ...draft, live: false }) : draft.slot, live: false }])
      else this.persist(id)
    }
    // Whether it arrived is unknown: a read settles it, otherwise 重試 repeats the same ids.
    const op = row.op
    if (op && !(this.state.ops[id] ?? []).some(entry => entry.key === op.key)) {
      const left: CanvasOp = { ...op, state: 'failed', error: op.error || uiText(LEFT_BEHIND) }
      keep(op.key, { canvasId: id, op: left })
      this.setOps(id, ops => [...ops, left])
      this.settleOps(id)
    }
  }
  private persist(id: string) {
    const next = new Map<string, { key: string[]; row: LocalRow }>()
    const add = (own: string, row: LocalRow) => { const key = localKey(this.scope, id, own); next.set(JSON.stringify(key), { key, row }) }
    for (const { live: _, ...draft } of this.state.drafts[id] ?? []) if (hasDraftBody(draft)) add(draft.id, { canvasId: id, draft })
    for (const op of this.state.ops[id] ?? []) if ((hasWords(op) || (op.kind === 'remove' && op.giveUp)) && (op.state !== 'acked' || (op.kind === 'choose' || op.kind === 'outcome' || op.kind === 'restoreEdit'))) add(op.key, { canvasId: id, op })
    const deletes = [...this.rows.values()].filter(({ key, row }) => row.canvasId === id && !next.has(JSON.stringify(key))).map(({ key }) => key)
    const puts = [...next].filter(([key, { row }]) => JSON.stringify(this.rows.get(key)?.row) !== JSON.stringify(row)).map(([, entry]) => entry)
    for (const key of deletes) this.rows.delete(JSON.stringify(key))
    for (const [key, entry] of next) this.rows.set(key, entry)
    // What could not be stored is no row another window could have taken away.
    if (puts.length || deletes.length) void writeLocal(puts, deletes).catch(() => { for (const { key } of puts) this.rows.delete(JSON.stringify(key)) })
  }

  draft(id: string, slot: string): CanvasDraft | null { return this.state.drafts[id]?.find(draft => draft.slot === slot) ?? null }
  private setDrafts(id: string, change: (drafts: CanvasDraft[]) => CanvasDraft[]) {
    this.set({ drafts: { ...this.state.drafts, [id]: change(this.state.drafts[id] ?? []) } })
    this.persist(id)
  }
  clearDraft(id: string, slot: string) { if (this.draft(id, slot)) this.setDrafts(id, drafts => drafts.filter(draft => draft.slot !== slot)) }
  /** What the user just typed into a slot. */
  type(id: string, slot: string, target: DraftTarget, text: string) {
    const kept = this.draft(id, slot)?.id ?? crypto.randomUUID()
    this.setDrafts(id, drafts => [...drafts.filter(draft => draft.slot !== slot), { id: kept, slot, target, text, live: true }])
  }
  /** A transcript for the slot and place it was spoken for, wherever the reader is by now. */
  dictate(id: string, slot: string, target: DraftTarget, text: string) {
    this.startDraft(id, slot, target)
    this.type(id, slot, target, [this.draft(id, slot)?.text.trimEnd(), text].filter(Boolean).join(' '))
  }
  /** Changing targets parks words locally; only explicit sends post them. */
  startDraft(id: string, slot: string, target: DraftTarget, text = '') {
    const same = (other: DraftTarget) => JSON.stringify(other) === JSON.stringify(target)
    const current = this.draft(id, slot)
    if (current && same(current.target)) return
    this.setDrafts(id, drafts => {
      const restored = drafts.find(draft => draft.slot !== slot && draft.slot.split('\n')[0] === slot.split('\n')[0] && same(draft.target))
      const kept = drafts.filter(draft => draft !== current && draft !== restored)
      if (current && hasDraftBody(current)) kept.push({ ...current, slot: asideSlot(current) })
      kept.push(restored ? { ...restored, slot } : { id: crypto.randomUUID(), slot, target, text, live: true })
      return kept
    })
  }
  /** Post what a slot holds: the key it was listed under and the item it became, or null when nothing was posted. */
  settle(id: string, slot: string): { key: string; itemId: string | null } | null {
    const draft = this.draft(id, slot), detail = this.state.details[id]
    if (!draft) return null
    if (!hasDraftBody(draft)) { this.clearDraft(id, slot); return null }
    if (!detail || tooLong(draft.text)) return null
    const write = writeOf(draft, detail, this.nextNumber(id))
    // Asked before this window's own change to the row.
    const there = draft.live ? null : hasLocal(localKey(this.scope, id, draft.id))
    this.clearDraft(id, slot)
    if (!write) return null
    const pageId = slotPage(slot) || detail.threads.find(thread => thread.id === write.threadId)?.anchor.pageId || ''
    return { key: draftKey(draft), itemId: madeItem(this.write(id, write, pageId, undefined, there)) }
  }
  /** Post what was typed since this screen opened; text left from before waits for the user. */
  settleTyped(): Array<{ key: string; itemId: string | null }> {
    return Object.entries(this.state.drafts).flatMap(([id, drafts]) => drafts.filter(draft => draft.live).flatMap(draft => this.settle(id, draft.slot) ?? []))
  }
  /** The page's draft, or the empty one a comment starts from on these pages. */
  pageDraft(detail: CanvasDetail, pageId: string, sectionId: string | null = null): CanvasDraft {
    const page = pageOf(detail.doc, pageId), anchor = sectionId ? sectionAnchor(pageId, sectionId) : page ? wholePage(page) : pageAnchor(pageId), slot = pageSlot(pageId, anchor.blockId)
    return this.draft(detail.canvas.id, slot) ?? { id: '', slot, target: { kind: 'new', anchor, anchorRev: detail.canvas.rev, image: anchorImage(detail.doc, anchor) }, text: '', live: false }
  }
  /** The number a new comment is expected to get (the daemon decides). */
  nextNumber(id: string): number {
    return Math.max(this.numbers.get(id) ?? 0, 0, ...(this.state.details[id]?.threads ?? []).map(thread => thread.number)) + 1
  }

  /**
   * The old report viewer's comments of this visit become ordinary comments
   * here, with ids made from their own, so a repeat is the same comment. They
   * are cleared there once they have arrived; one without a place is listed.
   * Runs again after every read: one whose answer never came is tried again.
   */
  adopt(notes: Notes, place: (comment: ScreenComment) => Place | null, visitId = '') {
    this.notes = notes
    const stray: ScreenComment[] = []
    for (const comment of [...notes.current()].sort((a, b) => a.createdAt - b.createdAt)) {
      const found = Object.entries(this.state.ops).flatMap(([id, ops]) => ops.filter(op => op.local?.id === comment.id).map(op => ({ id, op })))[0]
      if (found) { if (found.op.state === 'failed' && !found.op.refused) this.retry(found.id, found.op.key); continue }
      const arrived = [...this.confirmed].flatMap(([id, { detail }]) => detail.threads.filter(thread => thread.id === comment.id).map(thread => ({ id, thread })))[0]
      if (arrived) {
        const stored = arrived.thread.messages.find(message => message.id === `${comment.id}-message`)
        if (!stored || stored.body === comment.text.trim()) notes.clear([comment])
        // Reworded in the old viewer after it arrived; also reworded on a canvas, nobody can say which is meant.
        else if (stored.editedAt || tooLong(comment.text)) stray.push(comment)
        else this.write(arrived.id, { kind: 'edit', threadId: comment.id, messageId: stored.id, body: comment.text.trim(), expected: stored.body }, arrived.thread.anchor.pageId, { id: comment.id, text: comment.text })
        continue
      }
      const at = place(comment)
      if (!at || tooLong(comment.text)) { stray.push(comment); continue }
      this.write(at.canvasId, { kind: 'comment', threadId: comment.id, messageId: `${comment.id}-message`, itemId: `${comment.id}-item`, anchor: at.anchor, anchorRev: at.anchorRev, image: at.image,
        number: this.nextNumber(at.canvasId), body: comment.text.trim() }, at.anchor.pageId, { id: comment.id, text: comment.text })
    }
    this.strays.set(visitId, { notes, list: stray })
    this.listStrays()
  }
  private listStrays() { this.set({ stray: shareStructure(this.state.stray, [...this.strays.values()].flatMap(({ list }) => list)) }) }
  /** Without a canvas to carry them they go with the decision as they always did. */
  release(visitId: string) { if (this.strays.delete(visitId)) this.listStrays() }
  /** Those of this visit no canvas has taken: they ride on nothing until the user says what becomes of them. */
  unadopted(comments: readonly ScreenComment[]): number {
    return comments.filter(comment => !Object.values(this.state.ops).some(ops => ops.some(op => op.local?.id === comment.id))).length
  }
  /** What to run after every read while the report is on screen. */
  afterRead: (() => void) | null = null
  /** A comment that has no place here was taken out by the user. */
  dropStray(id: string) {
    for (const entry of this.strays.values()) {
      if (!entry.list.some(comment => comment.id === id)) continue
      entry.notes.remove(id)
      entry.list = entry.list.filter(comment => comment.id !== id)
    }
    this.listStrays()
  }

  // ---- writes -----------------------------------------------------------------

  private setOps(id: string, change: (ops: CanvasOp[]) => CanvasOp[]) {
    const before = this.state.ops[id] ?? [], next = change(before)
    if (next.length !== before.length || next.some((op, index) => op !== before[index])) {
      this.set({ ops: { ...this.state.ops, [id]: next } })
      this.persist(id)
      for (const op of before) if (!next.some(entry => entry.key === op.key)) { this.givenUp.get(op.key)?.(); this.stillThere.delete(op.key) }
      const arrived = before.flatMap(op => op.local && !next.some(entry => entry.key === op.key) ? [op.local] : [])
      if (arrived.length) this.notes?.clear(arrived)
    }
    this.project(id)
  }
  private op(id: string, key: string) { return this.state.ops[id]?.find(entry => entry.key === key) }
  private patchOp(id: string, key: string, patch: Partial<CanvasOp>) {
    this.setOps(id, ops => ops.map(op => op.key === key ? { ...op, ...patch } as CanvasOp : op))
  }
  /** Compare every pending write with the last read. */
  private settleOps(id: string) {
    const read = this.confirmed.get(id)
    if (!read) return
    const again: string[] = [], waiting = new Set<string>()
    this.setOps(id, ops => ops.flatMap((op): CanvasOp[] => {
      const about = 'messageId' in op ? op.messageId : ''
      const verdict = reconcile(op, read.detail, read.seq, waiting.has(about))
      if (about && verdict !== 'done') waiting.add(about)
      if (verdict === 'keep') return [op]
      if (verdict === 'done') return []
      if (verdict === 'resend') { again.push(op.key); return [{ ...op, state: 'sending' }] }
      // A write of its own: an answer still on its way belongs to the comment, not to this.
      const { threadId, messageId, body, pageId } = op as WordOp
      const edit = fresh({ kind: 'edit', threadId, messageId, body, expected: verdict.edit }, pageId)
      if (verdict.refused) return [{ ...edit, state: 'failed', refused: true, code: 'canvas_message_changed', error: uiText('這則意見在別處改過，請看過再送。') }]
      again.push(edit.key)
      return [edit]
    }))
    for (const key of again) this.enqueue(id, key)
    // A draft another window posted is no draft any more; other words in its place are another comment.
    const posted = (draft: CanvasDraft) => read.detail.threads.flatMap(thread => thread.messages).find(message => message.id === `${draft.id}-message`)
    if (this.state.drafts[id]?.some(posted)) this.setDrafts(id, drafts => drafts.flatMap(draft => {
      const message = posted(draft)
      return !message ? [draft] : message.body === draft.text.trim() ? [] : [{ ...draft, id: crypto.randomUUID() }]
    }))
  }

  write(id: string, write: CanvasWrite, pageId = '', local?: CanvasOp['local'], stillThere?: Promise<boolean> | null): CanvasOp {
    const ops = this.state.ops[id] ?? []
    if (write.kind === 'comment') this.numbers.set(id, Math.max(this.numbers.get(id) ?? 0, write.number))
    if (write.kind === 'edit') {
      // Words that did not arrive are changed where they are; what the first edit was meant to replace stays.
      const failed = ops.find((op): op is WordOp => hasWords(op) && op.state === 'failed' && op.messageId === write.messageId)
      if (failed) { this.patchOp(id, failed.key, { body: write.body } as Partial<CanvasOp>); this.retry(id, failed.key); return failed }
    }
    const made = ops.find(op => 'itemId' in write && madeItem(op) === write.itemId && op.state !== 'acked')
    if (write.kind === 'drop' && made) { this.discard(id, made.key); return made }
    const op: CanvasOp = { ...fresh(write, pageId), ...(local ? { local } : {}) }
    this.setOps(id, all => [...write.kind === 'remove' ? this.without(id, all, write.threadId) : all, op])
    if (stillThere) this.stillThere.set(op.key, within(stillThere, true))
    this.enqueue(id, op.key)
    return op
  }
  /** Taking a comment back removes its local words; outcome choices remain coordinated until confirmed. */
  private without(id: string, ops: CanvasOp[], threadId: string): CanvasOp[] {
    this.setDrafts(id, drafts => drafts.filter(draft => draft.target.kind === 'new' || draft.target.threadId !== threadId))
    return ops.filter(op => op.threadId !== threadId || (op.kind === 'choose' || op.kind === 'outcome' || op.kind === 'restoreEdit'))
  }
  /** Repeat a write whose answer never came. One that was refused is first fitted to what the canvas holds now. */
  retry(id: string, key: string) {
    const op = this.op(id, key)
    if (op?.state !== 'failed' || !hasWords(op)) return
    const detail = this.state.details[id]
    const next = detail && op.refused ? refit(op, detail, () => this.nextNumber(id)) : op
    const row = localKey(this.scope, id, key)
    if (this.rows.has(JSON.stringify(row))) this.stillThere.set(key, within(hasLocal(row), true))
    this.setOps(id, ops => ops.map(entry => entry.key === key ? { ...next, state: 'sending', error: '', refused: false, code: '' } : entry))
    this.enqueue(id, key)
  }
  /** Give up on words that could not be sent. A comment may have arrived all the same, so it is also taken back there. */
  discard(id: string, key: string) {
    const op = this.op(id, key)
    if ((op?.kind === 'choose' || op?.kind === 'outcome' || op?.kind === 'restoreEdit') && op.state !== 'failed') return
    if (op?.kind === 'comment') {
      const remove: CanvasOp = { ...fresh({ kind: 'remove', threadId: op.threadId }, ''), giveUp: true }
      this.setOps(id, ops => [...this.without(id, ops, op.threadId), remove])
      this.enqueue(id, remove.key)
    } else this.setOps(id, ops => ops.filter(entry => entry.key !== key))
  }

  /** A write once it was answered: accepted (with what it uploaded), refused or given up. */
  settled(id: string, key: string): Promise<CanvasOp | null> {
    return new Promise(resolve => {
      const check = () => {
        const op = this.op(id, key)
        if (op && op.state === 'sending') return false
        stop(); resolve(op ?? null); return true
      }
      const stop = this.subscribe(() => { check() })
      check()
    })
  }

  /** One at a time, in the order they were made; a failed one does not hold the next back. */
  private enqueue(id: string, key: string) { this.queue = this.queue.then(() => this.attempt(id, key)) }
  private async attempt(id: string, key: string): Promise<void> {
    let op = this.op(id, key)
    if (!op) return
    if (await this.stillThere.get(key) === false) { this.setOps(id, ops => ops.filter(entry => entry.key !== key)); return }
    try {
      if (op.kind === 'comment' && op.cropPath === undefined) {
        const uploaded = uploadCrop(this.client, id, op)
        const cropPath = await Promise.race([uploaded, new Promise<null>(resolve => { this.givenUp.set(key, () => resolve(null)) })])
        this.givenUp.delete(key)
        this.patchOp(id, key, { cropPath })
        op = this.op(id, key)
        if (!op) return
      }
      if (hasWords(op) && !op.tried.includes(op.body)) this.patchOp(id, key, { tried: [...op.tried, op.body] })
      await this.client.call(ROUTE[op.kind], inputOf(id, op), crypto.randomUUID())
      this.patchOp(id, key, { state: 'acked', error: '', ackSeq: ++this.seq })
      this.set({ notice: '' })
      void this.refresh()
    } catch (error) {
      const current = this.op(id, key)
      if (!current) return
      const refused = error instanceof CallError && error.definitive, code = error instanceof CallError ? error.code ?? '' : ''
      if (!hasWords(current)) {
        // Taken back by a read that shows it, however long that takes.
        if (current.kind === 'remove' && current.giveUp && !refused) { this.patchOp(id, key, { state: 'failed' }); return }
        this.setOps(id, ops => ops.filter(entry => entry.key !== key))
        this.set({ notice: plainFailure(error) })
        void this.refresh()
        return
      }
      if (current.kind === 'choose' || current.kind === 'outcome' || current.kind === 'restoreEdit') {
        this.patchOp(id, key, { state: 'failed', error: plainFailure(error), refused, code })
        void this.refresh()
        return
      }
      // Reworded while it was on its way: the newer words are what is left to send, and still replace what this one was meant to.
      const later = (this.state.ops[id] ?? []).find((entry): entry is WordOp => entry.kind === 'edit' && entry.messageId === current.messageId && entry.key !== key)
      if (later) {
        this.setOps(id, ops => ops.filter(entry => entry !== later).map(entry => entry.key === key ? { ...entry, body: later.body, state: 'sending' } as CanvasOp : entry))
        this.enqueue(id, key)
        return
      }
      // A refused upload is made again on the next try.
      this.patchOp(id, key, { state: 'failed', error: plainFailure(error), refused, code, ...(refused && current.kind === 'comment' ? { cropPath: undefined } : {}) })
      if (!refused) return
      const unread = await this.reread()
      this.settleOps(id)
      const after = this.op(id, key), detail = this.state.details[id]
      if (after?.state !== 'failed' || !hasWords(after) || !detail) return
      // The page moved on while the comment was written, or the edit meets the user's own earlier wording: no question to ask.
      const next = refit(after, detail, () => 0)
      if ((after.code === 'canvas_id_conflict' && !unread) || (after.kind === 'comment' ? after.code === 'canvas_anchor_missing' && next.kind === 'comment' && JSON.stringify([next.anchor, next.anchorRev]) !== JSON.stringify([after.anchor, after.anchorRev])
        : after.kind === 'edit' && next.kind === 'edit' && next.expected !== after.expected && after.tried.includes(next.expected))) this.retry(id, key)
    }
  }

  /** Everything that was being sent has been answered. */
  async idleQueue(): Promise<void> {
    for (let tail: Promise<void> | null = null; tail !== this.queue;) { tail = this.queue; await tail }
  }

  markSeen(id: string, pageId: string, rev: number) {
    if ((this.state.details[id]?.seen[pageId] ?? 0) >= rev) return
    const mark = (marks: Record<string, number>) => { this.seen.set(id, marks); this.project(id) }
    mark({ ...this.seen.get(id), [pageId]: rev })
    void Promise.resolve().then(() => this.client.call('canvas.markSeen', { canvasId: id, pageId, rev })).catch(() => {
      const { [pageId]: failed, ...rest } = this.seen.get(id) ?? {}
      if (failed === rev) mark(rest)
    })
  }

  /** A daemon without thread marks has no `seenAt` and is never asked. */
  markThreadSeen(id: string, threadId: string, at: number) {
    const thread = this.state.details[id]?.threads.find(entry => entry.id === threadId)
    if (thread?.seenAt === undefined || thread.seenAt >= at) return
    const mark = (marks: Record<string, number>) => { this.threadSeen.set(id, marks); this.project(id) }
    mark({ ...this.threadSeen.get(id), [threadId]: at })
    void Promise.resolve().then(() => this.client.call('canvas.markThreadSeen', { threadId, at })).catch(() => {
      const { [threadId]: failed, ...rest } = this.threadSeen.get(id) ?? {}
      if (failed === at) mark(rest)
    })
  }

  // ---- what is on screen --------------------------------------------------------

  /** A task detail shows this store until `hide`. Of several, the last one has the viewer and the sheet. */
  show(): { id: number; hide: () => void } {
    const id = ++this.visits, settle = () => this.set({ shownBy: this.hosts.at(-1) ?? 0 })
    this.hosts.push(id)
    settle()
    return { id, hide: () => {
      if (this.state.shownBy === id) { this.closeView(); this.closeSheet() }
      this.hosts = this.hosts.filter(host => host !== id)
      settle()
    } }
  }
  /** A decision card of this visit is on screen; its sheet does not outlive it. */
  card(visitId: string): () => void {
    this.cards.set(visitId, (this.cards.get(visitId) ?? 0) + 1)
    return () => {
      const left = this.cards.get(visitId)! - 1
      if (left) { this.cards.set(visitId, left); return }
      this.cards.delete(visitId)
      if (this.state.sheet && this.sheetVisit === visitId) this.closeSheet()
    }
  }
  openView(view: Omit<CanvasView, 'seq'>) { this.open(view.canvasId); this.closeSheet(); this.set({ view: { ...view, seq: ++this.viewSeq } }) }
  private pageOpeners = new Set<(canvasId: string) => void>()
  /** A task page of another kind (doc, html, ext) is shown by its tab: the task detail listens. */
  onOpenPage(listener: (canvasId: string) => void) { this.pageOpeners.add(listener); return () => { this.pageOpeners.delete(listener) } }
  openPage(canvasId: string) { this.closeSheet(); this.closeView(); for (const listener of [...this.pageOpeners]) listener(canvasId) }
  closeView = () => this.set({ view: null })
  openSheet(key: string | null, visitId = this.state.decision?.visitId ?? '') { this.sheetVisit = visitId; this.set({ sheet: { key } }) }
  /** What the sheet said is over with it. */
  closeSheet = () => this.set({ sheet: null, ...(this.pressing ? {} : { press: IDLE }) })
  clearNotice = () => this.set({ notice: '' })
  setVoice = (voice: boolean) => this.set({ voice })

  /**
   * The viewer is showing this page at this revision. Behind the send sheet
   * nothing counts as looked at, and pages a refusal named stay named until one
   * of them has been on screen (or none of them is left).
   */
  markShown(id: string, rev: number, pageId: string | null) {
    if (this.state.sheet) return
    const detail = this.state.details[id]
    this.shown.set(id, { rev, visitId: detail?.canvas.decisionVisitId ?? null,
      source: !!detail?.doc.pages.some(page => page.blocks.some(block => block.nature === 'source')),
      decisions: [...new Set([...this.cards.keys(), ...(this.state.decision ? [this.state.decision.visitId] : [])])] })
    const seen = (entry: CanvasChanged) => entry.canvasId === id && entry.rev <= rev
      && (entry.pages.some(page => page.id === pageId) || !entry.pages.some(page => detail && pageOf(detail.doc, page.id)))
    if (this.state.changed.some(seen)) this.set({ changed: this.state.changed.filter(entry => !seen(entry)) })
  }
  /** Here or on another device. */
  lookedAt = (id: string) => this.shown.has(id) || Object.keys(this.state.details[id]?.seen ?? {}).length > 0
  /** The revisions a decision answers: as last looked at during this visit, else as listed on the panel. */
  revisions(visitId: string): Record<string, number> {
    return Object.fromEntries(this.carried(visitId).map(canvas => {
      const shown = this.shown.get(canvas.id)
      return [canvas.id, shown && shown.visitId === canvas.decisionVisitId ? shown.rev : canvas.rev]
    }))
  }
  /**
   * One decision at a time. `work` gets a way to ask in the sheet, which does
   * nothing once the task was left, and answers with why it did not go.
   */
  async press(visitId: string, work: (ask: (key: string | null) => boolean) => Promise<string>): Promise<void> {
    if (this.pressing) return
    const host = this.state.shownBy
    this.pressing = true
    this.set({ press: { visitId, busy: true, error: '' } })
    // Decision drafts are kept by the host: a press right after one was saved or cleared waits for that write.
    while (this.decisionPending) await this.decisionWrite
    const error = this.decisionDraftError() || this.outcomeError() || await work(key => {
      const here = this.state.shownBy === host && this.cards.has(visitId)
      if (here) this.openSheet(key, visitId)
      return here
    }).catch(caught => asError(caught).message)
    this.pressing = false
    this.set({ press: error ? { visitId, busy: false, error } : IDLE })
  }
  refuse(visitId: string, changed: CanvasChanged[]) { this.set({ changed, recheck: visitId }); void this.refresh() }
  decided() { this.set({ sheet: null, view: null, changed: [], recheck: null, notice: '' }); void this.refresh() }
  setDecision(decision: CanvasDecisionHandle | null) { this.set({ decision }) }
}

const fresh = (write: CanvasWrite, pageId: string): CanvasOp =>
  ({ ...write, key: crypto.randomUUID(), state: 'sending', error: '', refused: false, code: '', at: Date.now(), ackSeq: 0, pageId, tried: [] }) as CanvasOp

/** A refused write, fitted to the canvas as it is now: a place that exists, the text an edit would replace, or a comment of its own when it cannot be said there. */
function refit(op: WordOp, detail: CanvasDetail, number: () => number): WordOp {
  if ((op.kind === 'choose' || op.kind === 'outcome' || op.kind === 'restoreEdit')) return op
  const thread = detail.threads.find(entry => entry.id === op.threadId), id = crypto.randomUUID()
  const taken = op.code === 'canvas_id_conflict', ids = { messageId: `${id}-message`, ...(op.kind === 'reopen' ? { newItemId: `${id}-item` } : {}) }
  if (thread && op.kind !== 'comment' && !needsOwnComment(op)) {
    return op.kind === 'edit' ? { ...op, expected: thread.messages.find(entry => entry.id === op.messageId)?.body ?? op.expected }
      : taken ? { ...op, ...ids, ...(op.kind === 'reply' && op.itemId ? { itemId: `${id}-item` } : {}) } : op
  }
  const anchor = relocate(detail.doc, op.kind === 'comment' ? op.anchor : pageAnchor(op.pageId))
  const image = op.kind === 'comment' ? op.image : anchorImage(detail.doc, anchor)
  const place = { anchor, anchorRev: detail.canvas.rev, image }
  // Its ids were never used, unless they belong to something else by now.
  if (op.kind === 'comment' && !taken) return { ...op, ...place }
  return { ...op, kind: 'comment', threadId: id, messageId: `${id}-message`, itemId: `${id}-item`, number: number(), tried: [], cropPath: undefined, ...place } as WordOp
}

function inputOf(canvasId: string, op: CanvasOp): unknown {
  switch (op.kind) {
    case 'choose': return { id: op.key, canvasId, proposalId: op.proposalId, optionIds: op.optionIds, canvasVersion: op.canvasVersion, canvasRevisions: op.canvasRevisions, canvasItems: op.canvasItems }
    case 'restoreEdit': return { id: op.key, canvasId, editId: op.editId, expectedVersion: op.expectedVersion }
    case 'outcome': return { messageId: op.messageId, outcomeId: op.outcomeId, choice: op.body }
    case 'comment': return { id: op.threadId, messageId: op.messageId, itemId: op.itemId, canvasId, anchor: op.anchor, anchorRev: op.anchorRev, body: op.body, cropPath: op.cropPath ?? null }
    case 'reply': return { id: op.messageId, itemId: op.itemId, threadId: op.threadId, body: op.body }
    case 'edit': return { messageId: op.messageId, body: op.body, expectedBody: op.expected }
    case 'reopen': return { itemId: op.itemId, messageId: op.messageId, newItemId: op.newItemId, body: op.body }
    case 'remove': return { threadId: op.threadId }
    case 'drop': case 'restore': case 'verify': return { itemId: op.itemId }
  }
}

const stores = new Map<string, CanvasStore>()
export function canvasStore(client: WorkspaceClient, host: string | CanvasHost): CanvasStore {
  const identity = typeof host === 'string' ? [host] : host.kind === 'task' ? [host.id] : [host.kind, host.id]
  const key = JSON.stringify([(client as Partial<WorkspaceClient>).connection?.url ?? '', ...identity])
  const store = stores.get(key) ?? new CanvasStore(client, host)
  store.client = client
  // Tasks visited long ago make room, unless something is still on screen or unsent there.
  stores.delete(key)
  stores.set(key, store)
  for (const [old, entry] of stores) if (stores.size > STORES_KEPT && entry !== store && entry.idle) stores.delete(old)
  return store
}
export function resetCanvasStoresForTests() { stores.clear() }
