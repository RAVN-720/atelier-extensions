import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { Dialog } from '../../../view-ui/Overlay'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, RotateCcw, Sparkles, X } from 'lucide-react'
import draw from './draw.json'

export const INSPIRATION_CHORES = draw.cards.map(({ id, band, text }) => ({
  id, band: band as keyof typeof draw.bands, get label() { return uiText(text) }
}))
type InspirationChore = typeof INSPIRATION_CHORES[number]
const indices = new Map(INSPIRATION_CHORES.map((card, index) => [card.id, index]))
export function inspirationChoreById(id: string) {
  const index = indices.get(id)
  return index === undefined ? undefined : INSPIRATION_CHORES[index]
}

function drawRank(random: () => number, blocked: Uint8Array, total: number) {
  let rank = Math.min(total - 1, Math.max(0, Math.floor(random() * total)))
  for (let block = 0; block < blocked.length; block++) {
    const available = draw.ranks[blocked[block]]
    if (rank >= available.length) { rank -= available.length; continue }
    return INSPIRATION_CHORES[block * draw.width + available[rank]]
  }
  throw new RangeError('Invalid inspiration rank table')
}

export function drawInspirationChore(random: () => number = Math.random, exclude: readonly string[] = []) {
  const blocked = new Uint8Array(draw.blocks)
  let total = INSPIRATION_CHORES.length
  for (const id of exclude) {
    const index = indices.get(id)
    if (index === undefined) continue
    const block = Math.floor(index / draw.width), bit = 1 << (index % draw.width)
    if (!(blocked[block] & bit)) { blocked[block] |= bit; total-- }
  }
  if (!total) { blocked.fill(0); total = INSPIRATION_CHORES.length }
  return drawRank(random, blocked, total)
}

// Draw from bottom to top so the last decoy differs from the winner.
export function inspirationTicker(random: () => number = Math.random, count = 12, followedBy?: string) {
  const blocked = new Uint8Array(draw.blocks), rows: InspirationChore[] = []
  let below = followedBy === undefined ? undefined : indices.get(followedBy)
  for (let i = 0; i < count; i++) {
    blocked.fill(0)
    if (below !== undefined) blocked[Math.floor(below / draw.width)] = 1 << (below % draw.width)
    const card = drawRank(random, blocked, INSPIRATION_CHORES.length - Number(below !== undefined))
    rows.push(card)
    below = indices.get(card.id)
  }
  return rows.reverse()
}
import { endOfLocalDay } from './state'
import { finishRound, ROUND_COOLDOWN_MS, useSchedule } from './useSchedule'
import type { ViewBridge, ViewState } from './bridge'

export const INSPIRATION_DRAW_MS = 2600
/**
 * The tail of the draw the reel spends already stopped: the winner sits in
 * the gold window for this long before the result card replaces it. The reel
 * animation is shortened by it, which both gives the draw a beat of stillness
 * to land on and leaves slack for a spin that started a frame or two after
 * the timer did — the settle is never cut off mid-slide.
 */
export const INSPIRATION_REEL_REST_MS = 180
/**
 * Rows on the reel: decoys plus the drawn chore last. The row count sets how
 * far the reel travels, and therefore how fast it has to run to cover it in
 * `INSPIRATION_DRAW_MS`; the keyframe in the extension stylesheet works in fractions of the
 * `--reel-travel` distance this component measures, so changing the count
 * here changes the speed and nothing else.
 */
export const INSPIRATION_REEL_ROWS = 33
/** Re-rolls per round; after this only "今天先不要" is left. */
export const INSPIRATION_MAX_REROLLS = 3
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * The slot reel. The chore was already drawn, so this only replays the choice:
 * decoy names scroll past and the real one comes to rest in the gold window.
 * It is decoration, so it stays out of the accessibility tree — the result
 * card below is what gets announced.
 */
function DrawReel({ result, decoys }: { result: InspirationChore; decoys: InspirationChore[] }) {
  // The travel is measured from the rows actually rendered rather than from
  // the constant, so a reel that ever ships with a different number of decoys
  // still comes to rest exactly on the result row.
  const style = {
    '--reel-spin': `${INSPIRATION_DRAW_MS - INSPIRATION_REEL_REST_MS}ms`,
    '--reel-travel': `calc(var(--reel-row) * ${decoys.length})`
  } as CSSProperties
  return <div className="inspiration-reel" aria-hidden="true" style={style}>
    <span className="inspiration-reel-window" />
    <List className="inspiration-reel-track">
      {decoys.map((chore, index) => <ListItem key={`${chore.id}-${index}`}>{chore.label}</ListItem>)}
      <ListItem data-result>{result.label}</ListItem>
    </List>
  </div>
}

type Phase = 'drawing' | 'result'

export function InspirationRound({ host, state: viewState, now = Date.now, random = Math.random }: {
  host: ViewBridge; state: ViewState; now?: () => number; random?: () => number
}) {
  useUiLocale()
  const { state } = useSchedule(host, viewState.active, now)
  const [phase, setPhase] = useState<Phase>('drawing')
  const [chore, setChore] = useState<InspirationChore | null>(null)
  const [drawnIds, setDrawnIds] = useState<string[]>([])
  const [decoys, setDecoys] = useState<InspirationChore[]>([])
  const [rerolls, setRerolls] = useState(0)
  const [error, setError] = useState('')
  const finishing = useRef(false)
  const close = useRef<HTMLButtonElement>(null)
  const drawToken = useRef(0)
  const drawTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearDrawTimer = useCallback(() => {
    if (drawTimer.current !== null) clearTimeout(drawTimer.current)
    drawTimer.current = null
  }, [])

  const runDraw = useCallback((exclude: string[]) => {
    const picked = drawInspirationChore(random, exclude)
    clearDrawTimer()
    drawToken.current += 1
    const token = drawToken.current
    setChore(picked)
    setDrawnIds([...exclude, picked.id])
    if (prefersReducedMotion()) {
      setDecoys([])
      setPhase('result')
      return
    }
    setDecoys(inspirationTicker(random, INSPIRATION_REEL_ROWS - 1, picked.id))
    setPhase('drawing')
    drawTimer.current = setTimeout(() => {
      drawTimer.current = null
      if (drawToken.current === token) setPhase('result')
    }, INSPIRATION_DRAW_MS)
  }, [clearDrawTimer, random])

  useEffect(() => {
    close.current?.focus({ preventScroll: true })
    runDraw([])
    return () => { drawToken.current++; clearDrawTimer() }
  }, [runDraw, clearDrawTimer])

  const finish = useCallback(async (hiddenUntil: number, accepted: boolean) => {
    if (finishing.current) return
    finishing.current = true
    try {
      await finishRound(host, now(), hiddenUntil, accepted)
      host.emit('dismiss')
    } catch {
      setError(uiText('沒有存到這次抽選。'))
      finishing.current = false
    }
  }, [host, now])
  const dismiss = () => { void finish(now() + ROUND_COOLDOWN_MS, false) }
  const reroll = () => {
    if (rerolls >= INSPIRATION_MAX_REROLLS) return
    setRerolls(count => count + 1)
    runDraw(drawnIds)
  }
  const band = chore ? draw.bands[chore.band] : null
  const rerollsLeft = INSPIRATION_MAX_REROLLS - rerolls
  return <Dialog as="section" className="inspiration-panel" data-placement={viewState.params.placement}
    aria-label={uiText("靈感抽選")} onEscape={dismiss}>
      <PageHeader className="inspiration-header">
        <div>
          <span><Sparkles size={14} /> {uiText("靈感")}</span>
          <h2>{phase === 'drawing' ? uiText('來抽一件小事') : uiText('這件如何？')}</h2>
          <p>{state.doneCount > 0 ? msg`今天已經做掉 ${state.doneCount} 件。` : uiText('不適用的話，可以再抽一次。')}</p>
        </div>
        <Pressable ref={close} data-atelier-view-autofocus className="inspiration-close" type="button" aria-label={uiText("關閉靈感")} onClick={dismiss}><X size={16} /></Pressable>
      </PageHeader>

      <div className="inspiration-stage" aria-busy={phase === 'drawing'}>
        {phase === 'drawing' && chore ? <>
          <DrawReel result={chore} decoys={decoys} />
          <p className="inspiration-spinning">{uiText("輪盤轉動中…")}</p>
        </> : chore && band && <>
          <article className="inspiration-result" aria-live="polite">
            <span className="inspiration-band">{uiText(band.duration)} · {uiText(band.kind)}</span>
            <h3>{chore.label}</h3>
            <p>{uiText(band.blurb)}</p>
          </article>
          <div className="inspiration-actions">
            <Pressable
              className="inspiration-reroll"
              type="button"
              disabled={rerollsLeft <= 0}
              title={rerollsLeft > 0 ? msg`還可以換 ${rerollsLeft} 次` : uiText('這一輪的重抽用完了')}
              onClick={reroll}
            >
              <RotateCcw size={14} /> {uiText("換一個")}
            </Pressable>
            <Pressable className="inspiration-accept" type="button" onClick={() => finish(now() + ROUND_COOLDOWN_MS, true)}>
              <Check size={14} /> {uiText("好，我做這個")}
            </Pressable>
          </div>
          <div className="inspiration-foot">
            <span>{rerolls > 0 ? msg`已重抽 ${rerolls} 次，還剩 ${rerollsLeft} 次` : msg`可以換 ${rerollsLeft} 次`}</span>
            <Pressable className="inspiration-snooze" type="button" onClick={() => finish(endOfLocalDay(now()), false)}>{uiText("今天先不要")}</Pressable>
          </div>
        </>}
      </div>
    {error && <p className="inspiration-error" role="alert">{error}</p>}
  </Dialog>
}
