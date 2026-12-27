import { readConfirmed, saveConfirmed, trackRead } from '../../../../../../../../view-ui/confirmed'
import type { PromptDecision, PromptTarget, PromptView, PromptWriteResult } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { sentenceSpan, promptSentences } from '../../../../../shared/prompt-spans'
import { flushDrafts } from './drafts'
import type { WorkflowPagesAPI } from '../api'
import { candidates, follow, issueAt, placeAtSentence, quoteOf, samePlace, sameSpan, sentencesOf, WHOLE, type Place } from './align'
import { decisionOf, withDecision, withDraft, withoutDecision, type Choice } from './document'
import { mergeEdits, mergeNewest, mergeOn, type Edited, type Merge } from './merge'
import type { EditPage } from './page'
import { Shelf, thisWindow, forgetWindow, type Windowed } from './shelf'
import { readField, readFirst, readOp, type DraftBase, type OpState, type StoredOp, type Why } from './stored'
export type { Why } from './stored'

/**
 * One prompt as this device knows it, outside the page that shows it: what the
 * host last answered, the writes it has not answered yet, and what was typed
 * and not sent. The page shows the first with the second laid over it, so a
 * choice shows at once and no answer undoes a later one. What waits survives
 * the page, and a restart; it follows its sentence through every newer text,
 * and where that cannot be told, it waits for the person.
 */
type Op = StoredOp | { kind: 'optimize' } | { kind: 'apply' | 'dismiss'; proposalId: string } | { kind: 'undo'; undoes: number }
type Decide = Extract<Op, { kind: 'decide' }>
/** `rev`: the revision its place is in. `id` stays through every attempt until the host has answered. */
interface Pending { id: string; rev: number; op: Op; tries: number; state: OpState; why: Why | null; /** The page it was typed on, to learn which draft that page now is. */ page?: EditPage; /** Another window made it: what this one decided since was decided without it. */ adopted?: boolean }

/** Half-typed words: an instruction or a rewrite of one place. */
export interface Unsent { id: string; place: Place | null; part: 'ask' | 'edit'; value: string; quote: string; rev: number; at: number; why: Why | null; /** The sentences it may be about. */ spots: number[] }
/** A choice that could not be sent as it is. */
export interface Held { id: string; choice: Choice; quote: string; why: Why; spots: number[] }
/** This window's edit, which met another one the host already had. */
export interface Clash { text: string; locale: string | null; rev: number; base: DraftBase | null }

export interface PromptState {
  view: PromptView | null
  /** Why the last write did not land. `waiting`: it is sent again once the host can be reached. */
  failure: 'conflict' | 'failed' | 'waiting' | null
  /** What the host said of it. */
  message: string | null
  /** What the last write could not do for the person. */
  note: string | null
  readFailed: boolean
  /** The change was just applied. */
  applied: boolean
  /** The revision applying wrote, until something else happens to the prompt. */
  undoable: number | null
  unsent: readonly Unsent[]
  held: readonly Held[]
  clash: Clash | null
  /** Entries kept on this device that could not be read. */
  unread: number
}

const RETRY = [1000, 2000, 4000, 8000, 15_000]
/** A long run is not worth repeating behind the person's back. */
const TRIES = 3
const APPLIED = 3000
/** Closer together than this nobody saw the one before. */
const CROSSED = 5000
const choiceKey = (choice: Choice | null): string => JSON.stringify(choice && Object.entries(choice).sort())
const stays = (op: Op): op is StoredOp => op.kind === 'decide' || op.kind === 'draft' || op.kind === 'discard' || op.kind === 'seen'
const edits = (op: Op) => op.kind === 'draft' || op.kind === 'discard'

export class PromptStore {
  private confirmed: PromptView | null = null
  private readonly cacheKey: unknown
  private restoring = false
  private ops: Pending[] = []
  private busy: Pending | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private doneTimer: ReturnType<typeof setTimeout> | undefined
  private answered = 0
  private reads = 0
  private lastRead = 0
  /** The host was out of reach: what it has now is read before anything is written. */
  private stale = false
  private readonly texts = new Map<number, readonly string[]>()
  private readonly real = new Map<string, string>()
  /** Choices with words this window made lately. */
  private readonly mine = new Map<string, { op: Decide; at: number }>()
  /** Decisions this window made. */
  private readonly named = new Set<string>()
  private readonly resumedFields = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly shelf: Shelf
  private readonly ready: Promise<void>
  private state: PromptState = { view: null, failure: null, message: null, note: null, readFailed: false, applied: false, undoable: null, unsent: [], held: [], clash: null, unread: 0 }

  constructor(private api: WorkflowPagesAPI, readonly target: PromptTarget, key: string, window: Windowed = thisWindow()) {
    this.cacheKey = ['workflowPrompt.view', target, api.locales ?? []]
    this.shelf = new Shelf(api.url, key, window)
    this.fromFirst()
    this.ready = this.adopt()
  }
  /** The connection was made anew; what waits goes out through it. */
  connect(api: WorkflowPagesAPI): void { this.api = api }

  get = (): PromptState => this.state
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  /** Nobody looks at it and nothing waits. */
  get idle(): boolean { return !this.listeners.size && !this.ops.length && !this.state.unsent.length }
  private set(patch: Partial<PromptState>): void {
    this.state = { ...this.state, ...patch }
    for (const id of this.resumedFields) if (!this.state.unsent.some(item => item.id === id)) this.resumedFields.delete(id)
    for (const listener of [...this.listeners]) listener()
  }

  // ─── What is kept on the device ────────────────────────────────────────────

  private keep(item: Pending): void {
    if (!stays(item.op)) return
    this.shelf.put('op', item.id, { rev: item.rev, state: item.state, why: item.why, op: item.op })
    this.keepText(item.rev)
  }
  private keepField(item: Unsent): void {
    const { place, part, value, quote, rev, at } = item
    this.shelf.put('field', item.id, { place, part, value, quote, rev, at })
    this.keepText(rev)
  }
  /** Without the text it is about, a place means nothing after a restart. */
  private keepText(rev: number): void { if (this.confirmed?.rev === rev && this.shelf.text(rev) === null) this.shelf.putText(rev, this.confirmed.text) }
  private textsOf(rev: number): readonly string[] | null {
    const known = this.texts.get(rev)
    if (known) return known
    const text = this.shelf.text(rev)
    if (text === null) return null
    const read = promptSentences(text).map(({ start, end }) => text.slice(start, end))
    this.texts.set(rev, read)
    return read
  }
  private fromFirst(): void {
    const { found, value } = this.shelf.takeFirst()
    if (!found) return
    const { fields, ops, unread } = readFirst(value === undefined ? 0 : value)
    this.ops = ops.map(item => ({ ...item, id: crypto.randomUUID(), tries: 0 }))
    this.state = { ...this.state, unread, unsent: fields.map((field, index) => ({ ...field, rev: 0, at: index, id: crypto.randomUUID(), why: null, spots: [] })) }
    for (const item of this.ops) this.keep(item)
    for (const item of this.state.unsent) this.keepField(item)
  }
  private async adopt(): Promise<void> {
    const found = await this.shelf.adopt().catch(() => [])
    if (!found.length) return
    let unread = 0
    const unsent: Unsent[] = []
    for (const { part, id, value } of found) {
      if (part === 'field') {
        const field = readField(value) ?? looseField(value)
        if (field) unsent.push({ ...field, id, why: null, spots: [] }); else unread++
      } else {
        const item = readOp(value)
        if (item) this.ops.push({ ...item, id, tries: 0, adopted: true }); else unread++
      }
    }
    // Several windows left an edit each: the newest goes out, the others wait for the person.
    const drafts = this.ops.filter(item => item.op.kind === 'draft' && item.state !== 'clash')
    for (const item of drafts.slice(0, -1)) if (item !== this.busy && !item.page) item.state = 'clash'
    for (const item of this.ops) this.keep(item)
    for (const item of unsent) this.keepField(item)
    this.set({ unread: this.state.unread + unread, unsent: [...this.state.unsent, ...unsent], clash: this.parked() })
    if (this.confirmed) this.show()
  }

  /** The edit that waits for the person; one at a time. */
  private get apart(): Pending | undefined { return this.ops.find(item => item.state === 'clash') }
  private parked(): Clash | null { const item = this.apart; return item?.op.kind === 'draft' ? { text: item.op.text, locale: item.op.locale, rev: item.rev, base: item.op.base } : null }

  // ─── What is shown ─────────────────────────────────────────────────────────

  private over(view: PromptView): PromptView {
    return this.ops.reduce((now, { id, op, rev, state }): PromptView => {
      if (state === 'held' || state === 'clash') return now
      switch (op.kind) {
        case 'decide': return op.decisionId && !op.choice ? withoutDecision(now, this.real.get(op.decisionId) ?? op.decisionId) : rev === now.rev ? withDecision(now, { ...this.about(op, now), choice: op.choice, decisionId: op.decisionId && (this.real.get(op.decisionId) ?? op.decisionId), id: `pending:${id}` }) : now
        case 'seen': return { ...now, dropped: now.dropped.filter(item => !op.ids.includes(item.id)) }
        case 'draft': return withDraft(now, { text: op.text, locale: op.locale, baseRev: rev, base: op.base })
        case 'discard': return withDraft(now, null)
        case 'dismiss': return { ...now, proposal: null }
        case 'optimize': return { ...now, proposal: { id: 'pending', baseRev: now.rev, state: 'running', error: null, edits: [], handovers: [], skipped: [], scoreBefore: now.score?.total ?? null, scoreAfter: null, createdAt: Date.now() } }
        default: return now
      }
    }, view)
  }
  /** A place as the host is told of it. */
  private about({ place }: Pick<Decide, 'place'>, view: PromptView) {
    if (place.kind === 'whole') return { issueId: null, span: null }
    if (place.kind === 'span') return { issueId: null, span: place.span }
    const issue = issueAt(view, place)
    return { issueId: issue?.id ?? null, span: issue ? null : sentenceSpan(view.text, place.sentence) }
  }
  /** What the host says now, with what it has not answered laid over it. */
  private show(view: PromptView | null = this.confirmed, patch: Partial<PromptState> = {}): void {
    const before = this.confirmed
    this.confirmed = view
    if (!view) return this.set(patch)
    if (!this.texts.has(view.rev)) this.texts.set(view.rev, sentencesOf(view))
    const unsent = this.settle(view, patch.unsent ?? this.state.unsent)
    this.crossed(view)
    const same = !!before && before.rev === view.rev && before.score?.total === view.score?.total && before.issues.map(issue => issue.id).join() === view.issues.map(issue => issue.id).join()
    if (!('applied' in patch) && this.state.applied && !same) patch.applied = false
    if (!('undoable' in patch) && this.state.undoable !== null && this.state.undoable !== view.rev) patch.undoable = null
    const held = this.ops.flatMap(({ id, op, state, why, rev }): Held[] => state === 'held' && op.kind === 'decide' && op.choice ? [{ id, choice: op.choice, quote: op.quote, why: why ?? 'refused', spots: why === 'unsure' ? candidates(op.place, this.textsOf(rev) ?? [], view) : [] }] : [])
    // Keep old revisions only while a field or write can still refer to them,
    // even when device storage failed. Rebase first, then release the rest.
    if (this.texts.size > 1) {
      const live = new Set([view.rev, ...this.ops.map(op => op.rev), ...unsent.map(field => field.rev)])
      for (const rev of this.texts.keys()) if (!live.has(rev)) this.texts.delete(rev)
    }
    this.set({ ...patch, unsent, held, clash: this.parked(), view: this.over(view) })
  }
  /** Two windows decided the same place in the same moment: the one that was replaced unseen is the person's to settle. */
  private crossed(view: PromptView): void {
    for (const [id, { op, at }] of [...this.mine]) {
      if (view.decisions.some(decision => decision.id === id)) continue
      this.mine.delete(id)
      const there = heldAt(view, op.place)
      if (!there || this.named.has(there.id) || there.decidedAt - at > CROSSED || (op.choice?.kind !== 'instruct' && op.choice?.kind !== 'edit') || choiceKey(op.choice) === choiceKey(there.choice)) continue
      const item: Pending = { id: crypto.randomUUID(), rev: view.rev, op: { ...op, field: null, typed: null, seen: there.id }, tries: 0, state: 'held', why: 'other' }
      this.ops.push(item)
      this.keep(item)
    }
  }
  /** Everything kept about an older text finds its place in this one, or says that it has none. */
  private settle(view: PromptView, fields: readonly Unsent[]): readonly Unsent[] {
    for (const item of this.ops) {
      if (item.op.kind !== 'decide' || item === this.busy || (item.state === 'held' && (item.why === 'refused' || item.why === 'other') && item.rev === view.rev)) continue
      if (item.rev === view.rev) continue
      const { op } = item
      if (op.place.kind === 'whole' || (op.decisionId && !op.choice)) { item.rev = view.rev; this.keep(item); continue }
      const before = this.textsOf(item.rev), found = before ? follow(op.place, before, view) : byWords(op.place, op.quote, view)
      const needs = op.choice?.kind === 'move' && !op.choice.target && typeof found === 'object' && !issueAt(view, found.place)
      if (typeof found === 'string' || needs) { item.state = 'held'; item.why = typeof found === 'string' ? found : 'gone' }
      else { Object.assign(item, { rev: view.rev }, item.why === 'refused' || item.why === 'other' ? {} : { state: 'waiting', why: null }); op.place = found.place }
      this.keep(item)
    }
    let changed = false
    const next = fields.map((item): Unsent => {
      if (item.rev === view.rev && item.place) { if (!item.why) return item; changed = true; return { ...item, why: null, spots: [] } }
      const before = item.place && this.textsOf(item.rev), found = item.place?.kind === 'whole' ? { place: item.place } : before ? follow(item.place!, before, view) : byWords(item.place, item.quote, view)
      changed = true
      if (typeof found === 'string') return { ...item, why: found, spots: found === 'unsure' && before ? candidates(item.place!, before, view) : [] }
      const moved: Unsent = { ...item, place: found.place, rev: view.rev, why: null, spots: [] }
      this.keepField(moved)
      return moved
    })
    if (changed) this.shelf.sweep()
    return changed ? next : fields
  }

  read = async (): Promise<void> => {
    await this.ready
    const turn = ++this.reads, before = this.answered
    if (!this.confirmed && !this.restoring) {
      this.restoring = true
      void readConfirmed<PromptView>(this.cacheKey).then(saved => {
        if (!saved || this.confirmed || before !== this.answered) return
        // Restore a display snapshot. Revalidate before replaying any pending edits.
        this.stale = true
        this.confirmed = saved
        this.texts.set(saved.rev, sentencesOf(saved))
        this.set({ view: this.over(saved) })
      })
    }
    try {
      const [view] = await Promise.all([trackRead(this.api.view(this.target), 'workflowPrompt.view'), this.adopt()])
      // A read that began before a write was answered may not have seen it.
      if (before !== this.answered) { if (!this.ops.some(item => item.state === 'waiting')) void this.read(); return }
      if (turn < this.lastRead) return
      saveConfirmed(this.cacheKey, view)
      this.lastRead = turn
      this.stale = false
      this.show(view, { readFailed: false, ...(this.state.failure === 'waiting' && !this.ops.some(item => item.state === 'waiting') ? { failure: null, message: null } : {}) })
      this.run()
    } catch {
      if (turn >= this.lastRead) this.set({ readFailed: true })
      const [item] = this.ops.filter(other => other.state === 'waiting')
      if (this.stale && item && !this.timer) this.later(item)
    }
  }
  private later(item: Pending): void {
    item.tries++
    this.timer = setTimeout(() => { this.timer = undefined; void this.read() }, RETRY[Math.min(item.tries, RETRY.length) - 1])
    if (item.tries > 1 && item.op.kind !== 'seen') this.show(this.confirmed, { failure: 'waiting' })
  }
  /** The host can be reached again. */
  retry = (): void => {
    clearTimeout(this.timer)
    this.timer = undefined
    void this.read()
    this.again()
    this.run()
  }
  /** A refused draft is offered once more: what stood in its way may be gone. */
  again = (): void => {
    for (const item of this.ops) if (item.state === 'refused') { this.rename(item); item.state = 'waiting'; this.keep(item) }
    this.run()
  }
  /** A write that was answered is another one when it goes out again. */
  private rename(item: Pending): void { this.shelf.drop('op', item.id); item.id = crypto.randomUUID(); item.tries = 0 }

  // ─── Sending ───────────────────────────────────────────────────────────────

  private remove(test: (item: Pending) => boolean): void {
    for (const item of this.ops.filter(test)) this.shelf.drop('op', item.id)
    this.ops = this.ops.filter(item => !test(item))
  }
  private push(op: Op, { rev = this.confirmed?.rev ?? 0, page }: { rev?: number; page?: EditPage } = {}): Pending {
    const waits = (item: Pending) => item !== this.busy
    // Only the newest choice about a place, and only the newest draft, are worth sending.
    if (op.kind === 'decide') this.remove(item => waits(item) && item.state === 'waiting' && item.rev === rev && item.op.kind === 'decide' && (op.decisionId ? item.op.decisionId === op.decisionId : op.place.kind !== 'whole' && !item.op.decisionId && samePlace(item.op.place, op.place)))
    if (edits(op)) this.remove(item => waits(item) && edits(item.op) && item.state !== 'clash')
    else if (op.kind !== 'seen') this.again()
    const item: Pending = { id: crypto.randomUUID(), rev, op, tries: 0, state: 'waiting', why: null, page }
    this.ops.push(item)
    this.keep(item)
    if (op.kind === 'seen') this.show()
    else {
      clearTimeout(this.doneTimer)
      this.show(this.confirmed, { failure: null, message: null, note: null, applied: false, undoable: null })
    }
    this.run()
    return item
  }
  private send({ id, rev, op }: Pending, view: PromptView): Promise<PromptView | PromptWriteResult> {
    const { api, target } = this
    switch (op.kind) {
      case 'decide': return api.decide({ target, ...(op.decisionId && !op.choice ? { issueId: null, span: null } : this.about(op, view)), ...(op.decisionId ? { decisionId: this.real.get(op.decisionId) ?? op.decisionId } : {}), choice: op.choice, expectedRev: rev }, id)
      case 'draft': return api.saveDraft({ target, text: op.text, locale: op.locale, expectedRev: rev, ...(op.locale && op.base?.sentences ? { baseSentences: op.base.sentences } : {}), ...(op.expected === undefined ? {} : { expectedDraft: op.expected }) }, id)
      case 'discard': return api.discardDraft({ target, ...(op.expected === undefined ? {} : { expectedDraft: op.expected }) }, id)
      case 'seen': return api.seeDropped({ target, ids: op.ids }, id)
      case 'optimize': return api.optimize({ target, expectedRev: rev }, id)
      case 'apply': return api.applyProposal({ target, proposalId: op.proposalId, expectedRev: rev }, id)
      case 'dismiss': return api.dismissProposal({ target, proposalId: op.proposalId }, id)
      case 'undo': return api.undo({ target, rev: op.undoes }, id)
    }
  }
  /** One write at a time, each until the host has answered it. */
  private run(): void {
    if (this.busy || this.timer || !this.confirmed || this.stale) return
    const item = this.ops.find(other => other.state === 'waiting')
    if (!item) return
    // What it addressed was never taken by the host, or is gone.
    if (item.op.kind === 'decide' && item.op.decisionId?.startsWith('pending:') && !this.real.has(item.op.decisionId) && !this.ops.some(other => `pending:${other.id}` === (item.op as Decide).decisionId)) { this.remove(other => other === item); this.show(); return this.run() }
    if (item.op.kind === 'decide' && item.op.choice && !item.op.decisionId && this.overtaken(item.op, !!item.adopted)) { Object.assign(item, { state: 'held', why: 'other' }); this.keep(item); this.show(); return this.run() }
    this.busy = item
    flushDrafts().then(() => this.send(item, this.confirmed!)).then(result => this.landed(item, result), error => this.missed(item, error))
  }
  /** Someone's words about this place came while the choice waited: they are not replaced unseen. */
  private overtaken({ place, seen, choice }: Decide, adopted: boolean): boolean {
    const there = this.confirmed && heldAt(this.confirmed, place)
    return seen !== undefined && !!there && there.id !== seen && there.id !== this.real.get(seen ?? '') && (adopted || !this.named.has(there.id)) && (there.choice.kind === 'instruct' || there.choice.kind === 'edit') && choiceKey(there.choice) !== choiceKey(choice)
  }
  private landed(item: Pending, result: PromptView | PromptWriteResult): void {
    const view = 'ok' in result ? result.view : result, conflict = 'ok' in result && !result.ok, { op } = item, before = this.confirmed
    this.busy = null
    this.answered++
    const patch: Partial<PromptState> = { failure: null, message: null, note: 'ok' in result && result.ok ? result.note ?? null : null }
    if (conflict && op.kind === 'decide' && item.rev !== view.rev) this.rename(item) // It finds its place in the newer text, or waits for the person.
    else if (conflict && edits(op) && !this.lies(op, view)) this.met(item, view)
    else {
      this.remove(other => other === item)
      if (conflict && op.kind !== 'draft') patch.failure = 'conflict'
      else {
        if (op.kind === 'decide') this.taken(item, op, before, view, patch)
        if (edits(op)) this.saved(item, view)
        if (op.kind === 'apply') {
          patch.applied = true
          patch.undoable = view.rev
          clearTimeout(this.doneTimer)
          this.doneTimer = setTimeout(() => this.set({ applied: false }), APPLIED)
        }
      }
    }
    // A run or an undo says nothing of a place: it is about the newest text.
    for (const next of this.ops) if (next.op.kind === 'optimize' || next.op.kind === 'apply') next.rev = next.rev === item.rev ? view.rev : next.rev
    this.show(view, patch)
    this.run()
  }
  /** The choice is the host's now: it has a name, and its field is done with, unless it was written on meanwhile. */
  private taken(item: Pending, op: Decide, before: PromptView | null, view: PromptView, patch: Partial<PromptState>): void {
    const known = new Set(before?.decisions.map(decision => decision.id)), mine = view.decisions.filter(decision => !known.has(decision.id) && choiceKey(decision.choice) === choiceKey(op.choice)).at(-1)
    if (mine) { this.real.set(`pending:${item.id}`, mine.id); this.named.add(mine.id); this.mine.set(mine.id, { op, at: mine.decidedAt }) }
    const field = op.field && this.state.unsent.find(other => other.id === op.field)
    if (field && field.value === op.typed) { this.shelf.drop('field', field.id); patch.unsent = this.state.unsent.filter(other => other !== field) }
  }
  private lies(op: Op, view: PromptView): boolean { return op.kind === 'discard' ? !view.draft : op.kind === 'draft' && view.draft?.text === op.text && view.draft.locale === op.locale }
  private saved(item: Pending, view: PromptView): void {
    const at = view.draft?.savedAt ?? null
    for (const next of this.ops) if (edits(next.op) && (next.page === item.page || !next.page)) (next.op as { expected?: number | null }).expected = at
    if (item.page) item.page.draftAt = at
  }
  /** The host has another edit than the one this was made on: both stay, and the person says which. */
  private met(item: Pending, view: PromptView): void {
    const { op } = item
    if (op.kind !== 'draft') { this.remove(other => other === item); return }
    // Someone took the other one back: nothing is in the way.
    if (!view.draft) { this.rename(item); op.expected = null; this.keep(item); return }
    const newer = this.ops.find(other => other !== item && other.page && other.page === item.page && other.op.kind === 'draft' && other.state === 'waiting')
    if (newer?.op.kind === 'draft') { op.text = newer.op.text; this.remove(other => other === newer) }
    item.state = 'clash'
    this.keep(item)
  }
  private missed(item: Pending, error: unknown): void {
    const definitive = !!error && typeof error === 'object' && 'definitive' in error && error.definitive === true, { op } = item
    this.busy = null
    if (!definitive && (stays(op) || item.tries + 1 < TRIES) && !(op.kind === 'seen' && item.tries > 4)) {
      this.stale = true
      this.later(item)
      return
    }
    this.answered++
    // Whether that was noted is nobody's concern.
    if (op.kind === 'seen') { this.remove(other => other === item); this.set({}); return this.run() }
    const message = definitive ? (error as Error).message : null
    // What was written is kept on the page, whatever the host says of it.
    if (op.kind === 'draft' && !this.ops.some(next => next !== item && edits(next.op))) { item.state = 'refused'; this.keep(item) }
    // A choice that waited is not simply gone: the person sees what it was.
    else if (op.kind === 'decide' && op.choice && item.tries > 0 && !op.field) { item.state = 'held'; item.why = 'refused'; this.keep(item) }
    else this.remove(other => other === item)
    this.show(this.confirmed, { failure: 'failed', message })
    void this.read()
    this.run()
  }

  // ─── What the person does ──────────────────────────────────────────────────

  /** `field`: the half-typed words the choice is made of; they are done with once the host has them. */
  decide = (place: Place, choice: Choice | null, field: string | null = null): void => {
    const { view } = this.state
    if (!view) return
    const typed = this.state.unsent.find(item => item.id === field)?.value ?? null
    // Enter twice asks once.
    if (place.kind === 'whole' && field && this.ops.some(({ op, state }) => state === 'waiting' && op.kind === 'decide' && op.field === field && op.typed === typed)) return
    this.push({ kind: 'decide', place, quote: quoteOf(view, place), choice, decisionId: null, field, typed, seen: heldAt(view, place)?.id ?? null })
  }
  /** Takes back exactly this choice. */
  takeOff = (decision: Pick<PromptDecision, 'id'>): void => {
    this.mine.delete(decision.id)
    const unsent = this.ops.find(item => `pending:${item.id}` === decision.id && item !== this.busy)
    if (unsent) { this.remove(item => item === unsent); return this.show() }
    this.push({ kind: 'decide', place: WHOLE, quote: '', choice: null, decisionId: decision.id, field: null, typed: null })
  }
  /** The person has read that these choices went. */
  seeDropped = (ids: string[]): void => { if (ids.length) this.push({ kind: 'seen', ids }) }

  field = (place: Place, part: Unsent['part']): Unsent | undefined => {
    const fields = this.state.unsent.filter(item => item.place && !item.why && item.part === part && samePlace(item.place, place))
    return fields.find(item => this.resumedFields.has(item.id)) ?? fields.at(-1)
  }
  /** Explicit field identity survives a later read adopting another window's words. */
  resumeField = (id: string): void => {
    const item = this.state.unsent.find(field => field.id === id)
    if (!item?.place || item.why) return
    for (const other of this.state.unsent) if (other.place && other.part === item.part && samePlace(other.place, item.place)) this.resumedFields.delete(other.id)
    this.resumedFields.add(id)
    this.set({})
  }
  /** Half-typed words of a place; null takes them away. */
  type = (place: Place, part: Unsent['part'], value: string | null): void => {
    const { view, unsent } = this.state, now = this.field(place, part)
    if (value === null) { if (now) this.drop(now.id); return }
    if (now?.value === value || !view) return
    const item: Unsent = now ? { ...now, value } : { id: crypto.randomUUID(), place, part, value, quote: quoteOf(view, place), rev: view.rev, at: Date.now(), why: null, spots: [] }
    this.keepField(item)
    this.set({ unsent: now ? unsent.map(other => other === now ? item : other) : [...unsent, item] })
  }
  /** Words that lost their place can still be written on. */
  retype = (id: string, value: string): void => {
    const item = this.state.unsent.find(other => other.id === id)
    if (!item) return
    this.keepField({ ...item, value })
    this.set({ unsent: this.state.unsent.map(other => other === item ? { ...item, value } : other) })
  }
  drop = (id: string): void => { this.shelf.drop('field', id); this.set({ unsent: this.state.unsent.filter(item => item.id !== id) }); this.shelf.sweep() }
  /** Words without their sentence go to the whole prompt, with what they were about. */
  rescue = (id: string, instruction: (quote: string, words: string, part: Unsent['part']) => string): void => {
    const field = this.state.unsent.find(item => item.id === id), held = this.ops.find(item => item.id === id && item.state === 'held')
    if (field) this.decide(WHOLE, { kind: 'instruct', instruction: fit(instruction, field.quote, field.value.trim(), field.part) }, id)
    else if (held?.op.kind === 'decide' && held.op.choice) {
      const { choice, quote } = held.op
      this.remove(item => item === held)
      if (choice.kind === 'instruct' || choice.kind === 'edit') this.decide(WHOLE, { kind: 'instruct', instruction: fit(instruction, quote, choice.kind === 'edit' ? choice.text : choice.instruction, choice.kind === 'edit' ? 'edit' : 'ask') })
      else this.show()
    }
  }
  /** The choice, all the same. */
  insist = (id: string): void => {
    const item = this.ops.find(other => other.id === id && other.state === 'held')
    if (item?.op.kind !== 'decide') return
    Object.assign(item, { state: 'waiting', why: null })
    item.op.seen = undefined
    this.keep(item)
    this.show()
    this.run()
  }
  dropHeld = (id: string): void => { this.remove(item => item.id === id && item.state === 'held'); this.show() }
  /** The person says which of several it is about. */
  settleAt = (id: string, sentence: number): void => {
    const { view } = this.state, field = this.state.unsent.find(item => item.id === id), held = this.ops.find(item => item.id === id)
    if (!view) return
    if (field?.place) { const item = { ...field, place: placeAtSentence(field.place, sentence), rev: view.rev, why: null, spots: [] }; this.keepField(item); this.set({ unsent: this.state.unsent.map(other => other === field ? item : other) }) }
    else if (held?.op.kind === 'decide') { held.op.place = placeAtSentence(held.op.place, sentence); Object.assign(held, { rev: view.rev, state: 'waiting', why: null }); this.keep(held); this.show(); this.run() }
  }

  /** What a page says now; null: nothing differs from the prompt. */
  saveDraft = (page: EditPage, text: string | null): void => {
    const now = this.state.view?.draft ?? null, met = this.ops.find(item => item.state === 'clash' && item.page === page), refused = this.ops.some(item => item.state === 'refused')
    // Two edits already met: this one waits for the person as it grows.
    if (met?.op.kind === 'draft') {
      if (text === null) { this.remove(item => item === met); return this.show() }
      met.op.text = text
      this.keep(met)
      return this.show()
    }
    if (!refused && !this.ops.some(item => edits(item.op)) && (text === null ? !now : now?.text === text && now.locale === page.locale)) return
    this.push(text === null ? { kind: 'discard', expected: page.draftAt } : { kind: 'draft', text, locale: page.locale, base: page.source, expected: page.draftAt }, { rev: page.rev, page })
  }
  /** What must be put together before the edit can go on: on a newer text, or with another edit. Null: that cannot be told, it is one or the other. */
  merge = (): Merge | null => {
    const { view, clash } = this.state, draft = view?.draft
    if (!view) return null
    if (clash) return !clash.base || draft?.locale !== clash.locale ? null : draft!.baseRev === clash.rev ? mergeEdits(clash as Edited, draft!.text) : mergeOn(view, clash as Edited, draft as Edited)
    return draft?.base ? mergeNewest(view, { text: draft.text, locale: draft.locale, base: draft.base }) : null
  }
  /** The edit as the person put it together; without a text, theirs as it stands. */
  keepDraft = (merged?: string): void => {
    const { view, clash } = this.state, draft = view?.draft
    if (!view || !this.confirmed) return
    const expected = this.confirmed.draft?.savedAt ?? null
    if (clash) {
      const apart = this.apart, together = merged !== undefined && draft?.baseRev !== clash.rev
      this.remove(item => item === apart)
      this.push({ kind: 'draft', text: merged ?? clash.text, locale: clash.locale, base: together ? null : clash.base, expected }, { rev: together ? this.confirmed.rev : clash.rev })
    } else if (draft) this.push({ kind: 'draft', text: merged ?? draft.text, locale: draft.locale, base: null, expected }, { rev: this.confirmed.rev })
  }
  discardDraft = (): void => {
    const apart = this.apart
    if (apart) { this.remove(item => item === apart); return this.show() }
    this.push({ kind: 'discard', expected: this.confirmed?.draft?.savedAt ?? null })
  }

  optimize = (): void => { if (this.state.view?.proposal?.state !== 'running') this.push({ kind: 'optimize' }) }
  apply = (): void => {
    const id = this.state.view?.proposal?.id
    if (id && !this.ops.some(item => item.op.kind === 'apply')) this.push({ kind: 'apply', proposalId: id })
  }
  dismiss = (): void => {
    const id = this.state.view?.proposal?.id
    if (!id) return
    // Not sent yet: there is nothing to call off.
    const unsent = this.ops.find(item => item.op.kind === 'optimize' && item !== this.busy)
    if (id === 'pending' && unsent) { this.remove(item => item === unsent); this.show() } else if (id === 'pending') this.once(this.dismiss)
    else this.push({ kind: 'dismiss', proposalId: id })
  }
  /** When the run in flight has a name. */
  private once(next: () => void): void {
    const stop = this.subscribe(() => { const { view } = this.state; if (view?.proposal?.id === 'pending') return; stop(); if (view?.proposal?.state === 'running') next() })
  }
  undo = (): void => { const { undoable } = this.state; if (undoable !== null) this.push({ kind: 'undo', undoes: undoable }) }
  /** The page no longer says that something could not be read. */
  readUnread = (): void => this.set({ unread: 0 })
}

/** What is decided about a place now. */
const heldAt = (view: PromptView, place: Place): PromptDecision | undefined => place.kind === 'whole' ? undefined : place.kind === 'span' ? view.decisions.find(item => sameSpan(place.span, item.span)) : decisionOf(view, place.sentence, issueAt(view, place))
/** An instruction at most this long is taken. */
const ASKED = 2000
function fit(instruction: (quote: string, words: string, part: Unsent['part']) => string, quote: string, words: string, part: Unsent['part']): string {
  const over = instruction(quote, words, part).length - ASKED
  return over <= 0 ? instruction(quote, words, part) : instruction(`${quote.slice(0, Math.max(0, quote.length - over - 1))}…`, words, part)
}
/** Kept before its text was: only words that stand once can be found again. */
function byWords(place: Place | null, quote: string, view: PromptView): { place: Place } | 'gone' | 'unsure' {
  const at = sentencesOf(view).flatMap((text, index) => text === quote ? [index] : [])
  if (!quote || !at.length) return 'gone'
  return at.length > 1 ? 'unsure' : { place: place ? placeAtSentence(place, at[0]) : { kind: 'sentence', sentence: at[0], issue: null } }
}
/** Words whose place could not be kept are words all the same. */
function looseField(value: unknown): (Omit<Unsent, 'id' | 'why' | 'spots'>) | null {
  const row = value as { value?: unknown; quote?: unknown; part?: unknown } | null
  return row && typeof row === 'object' && typeof row.value === 'string' && row.value ? { place: null, part: row.part === 'edit' ? 'edit' : 'ask', value: row.value, quote: typeof row.quote === 'string' ? row.quote : '', rev: 0, at: 0 } : null
}

/** Prompts opened lately stay read; one with something unsent always does. */
const KEPT = 40
const stores = new Map<string, PromptStore>()
export function promptStore(api: WorkflowPagesAPI, target: PromptTarget): PromptStore {
  const key = `${target.kind}:${target.id}${target.nodeId ? `:${target.nodeId}` : ''}`, name = `${api.url}|${key}`
  const store = stores.get(name) ?? new PromptStore(api, target, key)
  store.connect(api)
  stores.delete(name)
  stores.set(name, store)
  if (stores.size > KEPT) for (const [old, item] of stores) { if (stores.size <= KEPT) break; if (item !== store && item.idle) stores.delete(old) }
  return store
}
/** As a restart of the app leaves it: only what was kept on the device is known. */
export function forgetPromptStores(): void { stores.clear(); forgetWindow() }
