import viewCatalog from '../../messages.compiled.json'
import { compiledMessages } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DayPlan, NewItem, RepeatScope, ReplanProposal, TimeboxEditResult } from '../../src/shared/contracts/timebox'
import type { WorkspaceTransport } from './transport'
import { DEFAULT_FIELDS, errorText, isStaleProposal, type ItemField, type ItemFields } from './timebox-edit'
import { callTimebox, type TimeboxCommands, type TimeboxOutcome } from './useTimebox'

/** Adding and editing from the overlay day panel (screens 8–11): reading the user's sentence into fields,
 * sending an add or a dragged edge, and the placement preview that follows when anything else moves. */

/** The guess starts once typing has paused this long. */
export const GUESS_DELAY_MS = 500
/** Enter waits this long for a guess in flight, then sends what the row shows. */
export const GUESS_WAIT_MS = 5000
/** An applied or scheduled note stays in the panel footer this long. */
export const NOTE_MS = 4000
/** Another write in flight: try again for about this long before giving up. */
const BUSY_RETRY_MS = 250
const BUSY_RETRIES = 20

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** `timebox.guessItem` for the sentence: after a 500 ms pause, one request at a time (a newer sentence aborts the older one).
 * The last answer stays until a newer one arrives. It is a read: it never waits behind or blocks a write. */
export function useItemGuess(client: WorkspaceTransport | null, text: string) {
  const [value, setValue] = useState<{ text: string; item: NewItem } | null>(null)
  const [pending, setPending] = useState(false)
  const latest = useRef(value)
  const inflight = useRef<{ text: string; promise: Promise<NewItem | null>; controller: AbortController } | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; inflight.current?.controller.abort(); inflight.current = null }
  }, [])

  const request = useCallback((raw: string): Promise<NewItem | null> => {
    const sentence = raw.trim()
    if (!client || !sentence) return Promise.resolve(null)
    if (latest.current?.text === sentence) return Promise.resolve(latest.current.item)
    if (inflight.current?.text === sentence) return inflight.current.promise
    inflight.current?.controller.abort()
    const controller = new AbortController()
    setPending(true)
    const promise = callTimebox(client, 'timebox.guessItem', { text: sentence }, undefined, controller.signal)
      .then(item => {
        if (controller.signal.aborted || !alive.current) return null
        latest.current = { text: sentence, item }
        setValue(latest.current)
        return item
      })
      .catch(() => null)
      .finally(() => {
        if (inflight.current?.controller !== controller) return
        inflight.current = null
        if (alive.current) setPending(false)
      })
    inflight.current = { text: sentence, promise, controller }
    return promise
  }, [client])

  useEffect(() => {
    const sentence = text.trim()
    if (!sentence || latest.current?.text === sentence) return
    const timer = setTimeout(() => void request(sentence), GUESS_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text, request])

  /** The guess for this sentence: the one shown, the one in flight, or a new one; null after GUESS_WAIT_MS or a failure. */
  const settle = useCallback(async (raw: string): Promise<NewItem | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), GUESS_WAIT_MS) })
    try { return await Promise.race([request(raw), timeout]) } finally { clearTimeout(timer) }
  }, [request])

  const reset = useCallback(() => {
    inflight.current?.controller.abort()
    inflight.current = null
    latest.current = null
    setValue(null); setPending(false)
  }, [])

  return { value, pending, settle, reset }
}

const pick = (item: NewItem): ItemFields => ({
  estimateMinutes: item.estimateMinutes, priority: item.priority, deadline: item.deadline,
  complexity: item.complexity, fixedStart: item.fixedStart, repeat: item.repeat
})

/** The composer's draft: the user's sentence, what they set by hand (ink), and the rest from the guess or the defaults (accent). */
export function useItemDraft(client: WorkspaceTransport | null) {
  const [text, setText] = useState('')
  const [edited, setEdited] = useState<Partial<ItemFields>>({})
  const guess = useItemGuess(client, text)
  const fields: ItemFields = useMemo(() => ({ ...DEFAULT_FIELDS, ...(guess.value ? pick(guess.value.item) : null), ...edited }), [guess.value, edited])
  const isEdited = useCallback((name: ItemField) => name in edited, [edited])
  const set = useCallback(<K extends ItemField>(name: K, value: ItemFields[K]) => setEdited(previous => ({ ...previous, [name]: value })), [])
  const reset = useCallback((seed: Partial<ItemFields> = {}) => { setText(''); setEdited(seed); guess.reset() }, [guess.reset]) // eslint-disable-line react-hooks/exhaustive-deps
  const editedRef = useRef(edited); editedRef.current = edited
  const fieldsRef = useRef(fields); fieldsRef.current = fields

  /** Enter: waits for the sentence's guess (up to 5 s), then the item to send. Without a guess, what the row shows. */
  const finish = useCallback(async (raw: string): Promise<NewItem> => {
    const sentence = raw.trim()
    const settled = await guess.settle(sentence)
    const base = settled ? { ...DEFAULT_FIELDS, ...pick(settled) } : fieldsRef.current
    return { title: settled?.title?.trim() || sentence, ...base, ...editedRef.current }
  }, [guess.settle]) // eslint-disable-line react-hooks/exhaustive-deps

  return { text, setText, fields, isEdited, set, reset, finish, guessing: guess.pending, guessedTitle: guess.value?.item.title ?? null }
}

export type ItemDraft = ReturnType<typeof useItemDraft>

/** `date`: the day shown in the panel; left out for today, as the host defaults to today. */
export type EditRequest =
  | { kind: 'add'; item: NewItem; date?: string }
  | { kind: 'resize'; blockId: string; start: number; end: number; date?: string; scope?: RepeatScope }

export interface EditPreview {
  request: EditRequest
  proposal: ReplanProposal
  /** The latest 「排的時候又進來…」 of this preview; a rebuild that found nothing new keeps it. */
  rebuiltNote: string | null
}

export type EditNote = { text: string; tone: 'info' | 'error' }
export type EditOutcome = { ok: true; kind: TimeboxEditResult['kind'] } | { ok: false; error: string }

/**
 * Sends adds and dragged edges (with the day they belong to) and holds the placement preview.
 * - `applied` / `scheduled`: the plan or day view refreshes from the answer and the note shows for NOTE_MS.
 * - `proposal`: the calendar previews it until 套用 or 取消.
 * - The preview is rebuilt with the same request and `replaces` when 套用 is refused as stale or the shown
 *   day's plan moves past the revision it was built on. The old preview stays fully visible until the new one arrives.
 * `dayPlan` is the plan of the day shown (the preview's day: the panel does not change days while one is open).
 */
export function useTimeboxEdit(commands: TimeboxCommands, dayPlan: DayPlan | null | undefined) {
  const { attempt } = commands
  const [preview, setPreview] = useState<EditPreview | null>(null)
  const [note, setNote] = useState<EditNote | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [rebuilding, setRebuilding] = useState(false)
  const [applying, setApplying] = useState(false)
  const previewRef = useRef(preview); previewRef.current = preview
  const rebuild = useRef<Promise<void> | null>(null)
  const applyingRef = useRef(false)
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; clearTimeout(noteTimer.current) }
  }, [])

  const showNote = useCallback((text: string, tone: EditNote['tone'] = 'info') => {
    clearTimeout(noteTimer.current)
    setNote({ text, tone })
    noteTimer.current = setTimeout(() => { if (alive.current) setNote(null) }, tone === 'error' ? NOTE_MS * 1.5 : NOTE_MS)
  }, [])

  /** A write once no other write is in flight (the badge may be completing a block). */
  const whenFree = useCallback(async <T,>(send: () => Promise<TimeboxOutcome<T>>): Promise<TimeboxOutcome<T>> => {
    let outcome = await send()
    for (let tries = 0; !outcome.ok && outcome.busy && tries < BUSY_RETRIES && alive.current; tries++) {
      await sleep(BUSY_RETRY_MS)
      outcome = await send()
    }
    return outcome
  }, [])

  const send = useCallback((request: EditRequest, replaces?: string) => whenFree(() => {
    const extra = { ...(request.date ? { date: request.date } : {}), ...(replaces ? { replaces } : {}) }
    return request.kind === 'add'
      ? attempt('timebox.addItem', { item: request.item, ...extra })
      : attempt('timebox.resizeBlock', { blockId: request.blockId, start: request.start, end: request.end, ...(request.scope ? { scope: request.scope } : {}), ...extra })
  }), [attempt, whenFree])

  const settle = useCallback((request: EditRequest, result: TimeboxEditResult, previous: EditPreview | null) => {
    if (result.kind === 'proposal') {
      setPreview({ request, proposal: result.proposal, rebuiltNote: result.proposal.rebuiltNote ?? previous?.rebuiltNote ?? null })
      return
    }
    setPreview(null)
    showNote(result.note)
  }, [showNote])

  const submit = useCallback(async (request: EditRequest): Promise<EditOutcome> => {
    const outcome = await send(request)
    if (!outcome.ok) return { ok: false, error: outcome.busy ? uiText('另一個操作還在進行，請再按一次。') : errorText(outcome.error) }
    if (!alive.current) return { ok: true, kind: outcome.value.kind }
    setPreviewError('')
    settle(request, outcome.value, null)
    return { ok: true, kind: outcome.value.kind }
  }, [send, settle])

  /** Rebuilds the open preview; resolves once the new one (or a refusal) is in. One rebuild at a time. */
  const rebuildNow = useCallback((): Promise<void> => {
    if (rebuild.current) return rebuild.current
    const current = previewRef.current
    if (!current) return Promise.resolve()
    setRebuilding(true)
    const task = (async () => {
      const outcome = await send(current.request, current.proposal.id)
      if (!alive.current || previewRef.current?.proposal.id !== current.proposal.id) return
      if (outcome.ok) { setPreviewError(''); settle(current.request, outcome.value, current) }
      else setPreviewError(outcome.busy ? '' : errorText(outcome.error))
    })().finally(() => {
      rebuild.current = null
      if (alive.current) setRebuilding(false)
    })
    rebuild.current = task
    return task
  }, [send, settle])

  /** 套用 the latest preview. Refused as stale: the preview is rebuilt and shown, not applied unseen. */
  const apply = useCallback(async (): Promise<boolean> => {
    if (applyingRef.current) return false
    applyingRef.current = true; setApplying(true)
    try {
      if (rebuild.current) await rebuild.current
      const current = previewRef.current
      if (!current) return false
      const outcome = await whenFree(() => attempt('timebox.applyReplan', { proposalId: current.proposal.id }))
      if (!alive.current) return outcome.ok
      if (outcome.ok) { setPreview(null); setPreviewError(''); return true }
      if (isStaleProposal(outcome.error)) { applyingRef.current = false; await rebuildNow(); return false }
      setPreviewError(outcome.busy ? uiText('另一個操作還在進行，請再按一次。') : errorText(outcome.error))
      return false
    } finally {
      applyingRef.current = false
      if (alive.current) setApplying(false)
    }
  }, [attempt, whenFree, rebuildNow])

  /** 取消: the preview leaves at once; the host drops the proposal (a failed discard changes nothing). */
  const discard = useCallback(async () => {
    const current = previewRef.current
    setPreview(null); setPreviewError('')
    if (current) await whenFree(() => attempt('timebox.discardReplan', { proposalId: current.proposal.id }))
  }, [attempt, whenFree])

  /** 刪除 an own block or a saved item on `date` (left out for today); for a series, the occurrences `scope` names. */
  const remove = useCallback(async (blockId: string, scope: RepeatScope | undefined, title: string, date?: string): Promise<boolean> => {
    const outcome = await whenFree(() => attempt('timebox.removeBlock', { blockId, ...(date ? { date } : {}), ...(scope ? { scope } : {}) }))
    if (!alive.current) return outcome.ok
    if (outcome.ok) showNote(msg`刪除了${title}`)
    else showNote(outcome.busy ? uiText('另一個操作還在進行，請再按一次。') : errorText(outcome.error), 'error')
    return outcome.ok
  }, [attempt, whenFree, showNote])

  // The day's plan moved past the revision the preview was built on (`timebox:changed`): rebuild it.
  const revision = dayPlan?.revision
  const base = preview?.proposal.baseRevision
  useEffect(() => {
    if (base === undefined || revision === undefined || applyingRef.current) return
    if (revision > base) void rebuildNow()
  }, [revision, base, rebuildNow])

  // Closing the panel drops an open preview.
  useEffect(() => () => {
    const current = previewRef.current
    if (current) void attempt('timebox.discardReplan', { proposalId: current.proposal.id })
  }, [attempt])

  return { preview, note, showNote, previewError, rebuilding, applying, submit, apply, discard, remove, rebuild: rebuildNow }
}

export type TimeboxEdit = ReturnType<typeof useTimeboxEdit>
