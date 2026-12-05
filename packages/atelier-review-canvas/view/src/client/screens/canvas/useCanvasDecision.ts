import { useEffect, useMemo, useRef } from 'react'
import type { CanvasChanged } from '../../../shared/contracts/canvas'
import { returnOption, type DecisionOption } from '../../../shared/stage-decision'
import type { TestReport } from '../../../shared/stage-review-content'
import { placeOf } from '../../canvas/canvas-place'
import { canvasStore, type CanvasChoice, type CanvasDecisionHandle, type CanvasState } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import type { WorkspaceClient } from '../../transport'
import { useSustained } from '../../useSustained'
import type { ScreenCommentsApi } from '../screen-comment-store'

/** What `task.completeStage` says; without the look at the canvas it is what it always was. */
export type DecisionAnswer = { ok?: boolean; error?: string; canvasChanged?: CanvasChanged[]; canvasItemsChanged?: true } | undefined
export type DecisionLook = { canvasRevisions: Record<string, number>; canvasItems: string[] }
const keyOf = (option: DecisionOption) => option.condition ?? ''
const selectList = (state: CanvasState) => state.list
const selectDetails = (state: CanvasState) => state.details
const selectOps = (state: CanvasState) => state.ops
const selectDrafts = (state: CanvasState) => state.drafts
const selectStray = (state: CanvasState) => state.stray
const selectPress = (state: CanvasState) => state.press
const selectHost = (state: CanvasState) => state.host
const selectAsked = (state: CanvasState) => !!state.sheet || !!state.recheck

/**
 * A person's decision when the task has canvases, or may have: every choice
 * goes through one press. Words the daemon does not have, a recording and items
 * nobody has seen in the sheet stop it here; everything else the daemon judges
 * from what the person saw, so a press never reads first. Once pressed it does
 * not need this screen any more.
 */
export function useCanvasDecision({ client, taskId, visitId, enabled, options, labelOf, refused, locked, lockedLook, feedback, addFeedback, notes, report, importing, active = true, complete }: {
  client: WorkspaceClient
  taskId: string
  visitId: string
  enabled: boolean
  options: DecisionOption[]
  labelOf: (option: DecisionOption) => string
  refused: (condition: string) => boolean
  /** A command is not possible now; `lockedLook` once that has lasted. */
  locked: boolean
  lockedLook: boolean
  feedback: string
  addFeedback: (text: string) => void
  notes: ScreenCommentsApi
  report: TestReport | null
  /** The old report viewer is closed: its comments can move to the canvas. */
  importing: boolean
  /** This card is the one on screen; the viewer and the sheet are its. */
  active?: boolean
  /** Send the choice; without a look it goes the way it always did. */
  complete: (option: DecisionOption, look?: DecisionLook) => Promise<DecisionAnswer>
}): { on: boolean; count: number; busy: boolean; error: string; choose: (option: DecisionOption) => boolean } {
  const store = canvasStore(client, taskId)
  const list = useCanvasState(store, selectList), host = useCanvasState(store, selectHost), read = useCanvasState(store, selectDetails)
  const ops = useCanvasState(store, selectOps), drafts = useCanvasState(store, selectDrafts), stray = useCanvasState(store, selectStray)
  const carried = useMemo(() => enabled ? store.carried(visitId) : [], [store, enabled, visitId, list, host, read]) // eslint-disable-line react-hooks/exhaustive-deps
  const on = carried.length > 0
  const unsent = useMemo(() => enabled && store.unsent().length > 0, [store, enabled, ops, drafts, stray]) // eslint-disable-line react-hooks/exhaustive-deps
  // What waits to be changed, and this visit's old comments a canvas has not taken.
  const count = on ? store.openCount(visitId) + store.unadopted(notes.comments) : 0
  const pressed = useCanvasState(store, selectPress), mine = pressed.visitId === visitId
  const error = mine ? pressed.error : ''
  // A press is taken at once and looks like it only when it lasts.
  const busyLook = useSustained(mine && pressed.busy, 1000)
  const back = count ? returnOption(options) : undefined
  const choices: CanvasChoice[] = options.filter(option => !option.retry).map(option => ({
    key: keyOf(option), label: labelOf(option), primary: back ? option === back : option.tone === 'primary', refused: refused(keyOf(option)), returns: option === (back ?? returnOption(options))
  })).sort((a, b) => Number(b.primary) - Number(a.primary))

  // This visit's comments from the old viewer become the canvas's own, again on every snapshot until each has arrived.
  // While a canvas is carried they go no other way: until one of this visit can be read they are listed with the unsent.
  const adopt = () => {
    const now = enabled ? store.carried(visitId) : []
    if (!now.length) { store.release(visitId); return }
    const details = now.flatMap(canvas => canvas.decisionVisitId === visitId ? store.get().details[canvas.id] ?? [] : [])
    store.adopt(notes, comment => report ? placeOf(details, report, comment) : null, visitId)
  }
  const adopting = useRef(adopt)
  adopting.current = adopt
  useEffect(() => {
    if (!importing) return
    const run = () => adopting.current()
    run()
    store.afterRead = run
    return () => { if (store.afterRead === run) store.afterRead = null }
  }, [store, importing, active, carried, notes.comments])
  useEffect(() => () => store.release(visitId), [store, visitId])

  /** `listed`: what the sheet showed, when it is pressed there. */
  const press = (key: string | null, listed?: ReadonlySet<string>, without = false) => {
    const option = options.find(entry => !entry.retry && keyOf(entry) === key)
    if (locked || (key !== null && (!option || refused(key)))) return
    void store.press(visitId, async ask => {
      if (store.get().voice) { ask(key); return '錄音正在變成文字，請稍等一下再送出。' }
      adopt()
      const made = store.settleTyped()
      // As it is on screen now, whatever is read while the rest is answered.
      const canvasRevisions = store.revisions(visitId), waiting = key === null || store.openCount(visitId) > 0
      // This device's earlier words are part of the canvas; a decision without one does not wait for them.
      if (store.carried(visitId).length) await store.localReady()
      // Nothing is left behind: without the canvas its words still have to go somewhere.
      if (without && store.unsent().length) { ask(key); return store.unsentMessage() }
      if (!without) {
        if (!listed && (waiting || store.unsent().length)) { void store.refresh(); return ask(key) || !store.unsent().length ? '' : store.unsentMessage() }
        await store.idleQueue()
        if (store.unsent().length) { ask(key); return store.unsentMessage() }
        if (store.get().changed.length) { ask(key); return '' }
      }
      if (store.decisionDraftError() || store.outcomeError()) return store.decisionDraftError() || store.outcomeError()
      const shown = new Set(made.flatMap(entry => listed?.has(entry.key) && entry.itemId ? [entry.itemId] : []))
      const look = without || store.get().host === 'off' ? undefined : { canvasRevisions, canvasItems: store.openIds(visitId).filter(id => listed?.has(id) || shown.has(id)) }
      // A decision without a canvas fails where it always did: in the workspace's own notice.
      const quiet = !store.carried(visitId).length && !store.get().sheet
      const result = await complete(option!, look).catch((caught: unknown) => { throw quiet ? new Error('') : caught })
      if (result?.canvasChanged) {
        store.refuse(visitId, result.canvasChanged)
        // The sheet names the pages itself.
        return ask(key) && result.canvasChanged.length ? '' : result.error ?? ''
      }
      if (result?.ok === false) return quiet ? '' : result.error || '決定沒有送出，請重試。'
      store.decided()
      return ''
    })
  }
  const live = useRef({ press, addFeedback })
  live.current = { press, addFeedback }

  // The viewer and the sheet read the decision from the store; it changes there only when something shown changes.
  const asked = useCanvasState(store, selectAsked), own = useRef<CanvasDecisionHandle | null>(null)
  const present = enabled && (on || unsent || asked)
  const shown = JSON.stringify([visitId, choices, lockedLook, busyLook, error, feedback])
  useEffect(() => {
    if (!present || !active) return
    const decision = { visitId, choices, locked: lockedLook, busy: busyLook, error, feedback,
      choose: (key: string | null) => live.current.press(key), send: (key: string, listed: ReadonlySet<string>) => live.current.press(key, listed), sendWithout: (key: string) => live.current.press(key, new Set(), true), addFeedback: (text: string) => live.current.addFeedback(text) }
    own.current = decision
    store.setDecision(decision)
  }, [store, present, active, shown]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => present && active ? () => { if (store.get().decision === own.current) store.setDecision(null) } : undefined, [store, present, active, visitId])
  useEffect(() => enabled && active ? store.card(visitId) : undefined, [store, enabled, active, visitId])
  return { on, count, busy: busyLook, error, choose: option => {
    if (!enabled || (store.get().host === 'off' && !store.unsent().length && !store.decisionDraftError())) return false
    press(keyOf(option))
    return true
  } }
}
