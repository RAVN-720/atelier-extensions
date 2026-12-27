import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PromptDecision, PromptTarget, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { CallError } from '@atelier-core/client/transport'
import type { WorkflowPagesAPI } from '../api'
import { placeOf } from './align'
import { openPage, type EditPage } from './page'
import { settle } from './merge'
import { PromptStore } from './store'

/**
 * Two windows, a device that loses its host, restarts, and someone who writes
 * between any two keys. Every word typed must be at the host or within reach,
 * and no choice may be about another sentence than the one it was made on.
 */
const target: PromptTarget = { kind: 'step', id: 's1' }
interface Line { who: number; text: string }
const kept = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  kept.clear()
  vi.stubGlobal('localStorage', { get length() { return kept.size }, key: (index: number) => [...kept.keys()][index] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

async function session(seed: number) {
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  let who = 0, version = 0, offline = false, ids = 0
  const WORDS = ['Run tests.', 'Write it down.', 'Ask first.', 'Check it.']
  // Several sentences read the same: only where they stand tells them apart.
  let lines: Line[] = Array.from({ length: 7 }, (_, index) => ({ who: who++, text: index % 2 ? 'Run tests.' : `${WORDS[index / 2]}` }))
  let rev = 1, decisions: Array<PromptDecision & { who: number | null }> = [], draft: PromptView['draft'] = null
  const history = new Map<number, { text: string }>(), answers = new Map<string, unknown>()
  const textOf = () => lines.map(line => `- ${line.text}`).join('\n')
  const view = (): PromptView => {
    const text = textOf()
    history.set(rev, { text })
    let at = 0
    const sentences = lines.map(line => { const start = at + 2; at = start + line.text.length + 1; return { start, end: at - 1 } })
    return structuredClone({ target, text, rev, editable: true, score: null, scoreState: 'off', issues: [], sentences, originalLocale: 'en', translation: null, usedBy: [], decisions: decisions.map(({ who: _, ...item }) => item), dropped: [], draft, destinations: [], proposal: null } satisfies PromptView)
  }
  const taken: string[] = [], wrong: string[] = []
  const alive = new Set<string>()
  const windows: Array<{ id: string; life: { on: boolean }; store: PromptStore; page: EditPage | null }> = []
  const answer = (run: (input: any) => { ok: boolean }) => async (input: any, id: string) => {
    await Promise.resolve()
    if (offline) throw new CallError('offline', false)
    if (answers.has(id)) return { ok: true, view: view() }
    const { ok } = run(input)
    if (ok) { answers.set(id, true); for (const other of windows) setTimeout(() => void other.store.read()) }
    return ok ? { ok, view: view() } : { ok, conflict: true, view: view() }
  }
  /** What the person meant, by the words of the choice. */
  const meant = new Map<string, number>()
  const api = {
    url: 'h', view: async () => { if (offline) throw new CallError('offline', false); return view() },
    decide: answer(({ span, choice, expectedRev }) => {
      if (expectedRev !== rev) return { ok: false }
      if (span && lines[span.from.sentence]?.text !== span.quote) throw new CallError('選取的文字已經不同', true)
      const on = span ? lines[span.from.sentence].who : null
      if (choice.kind === 'instruct' && on !== null) { taken.push(choice.instruction); if (on !== meant.get(choice.instruction)) wrong.push(choice.instruction) }
      decisions = [...decisions.filter(item => on === null || item.who !== on), { id: `d${++ids}`, issueId: null, span, choice, decidedAt: ids, who: on }]
      return { ok: true }
    }),
    saveDraft: answer(({ text, locale, expectedRev, expectedDraft }) => {
      if (expectedDraft !== undefined && (draft?.savedAt ?? null) !== expectedDraft) return { ok: false }
      draft = { text, locale, savedAt: ++version, baseRev: expectedRev, base: { rev: expectedRev, text: history.get(expectedRev)!.text, translated: null }, changed: [], added: 0 }
      return { ok: expectedRev === rev }
    }),
    discardDraft: answer(({ expectedDraft }) => { if (expectedDraft !== undefined && (draft?.savedAt ?? null) !== expectedDraft) return { ok: false }; draft = null; return { ok: true } })
  } as unknown as WorkflowPagesAPI
  /** Someone writes: the host takes its decisions along, or keeps their words without a place. */
  const foreign = () => {
    const at = random(lines.length), next = [...lines]
    // A sentence that reads like another is only ever added: which of two was taken away no text can tell.
    const alone = lines.filter(line => line.text === lines[at].text).length === 1
    switch (random(4)) {
      case 0: next.splice(at, 0, { who: who++, text: `New ${who}.` }); break
      case 1: if (!alone) return; next.splice(at, 1); break
      case 2: if (!alone) return; next[at] = { who: who++, text: `Reworded ${who}.` }; break
      default: next.splice(at, 0, { who: who++, text: 'Run tests.' })
    }
    if (!next.length) return
    lines = next
    rev++
    decisions = decisions.map(item => {
      const now = lines.findIndex(line => line.who === item.who)
      return item.span && now < 0 ? { ...item, span: null, who: null } : item.span ? { ...item, span: { ...item.span, from: { ...item.span.from, sentence: now }, to: { ...item.span.to, sentence: now } } } : item
    })
  }
  /** A window that is closed answers nothing and sends nothing any more. */
  const close = (index: number) => { if (windows[index]) { alive.delete(windows[index].id); windows[index].life.on = false } }
  const launch = async (index: number) => {
    const id = `w${++ids}`
    close(index)
    alive.add(id)
    const life = { on: true }, own = Object.fromEntries(Object.entries(api).map(([name, call]) => [name, typeof call !== 'function' ? call : (...input: unknown[]) => life.on ? (call as (...args: unknown[]) => Promise<unknown>)(...input).then(value => life.on ? value : new Promise(() => {}), error => life.on ? Promise.reject(error) : new Promise(() => {})) : new Promise(() => {})])) as unknown as WorkflowPagesAPI
    windows[index] = { id, life, store: new PromptStore(own, target, 'step:s1', { id, alive: async () => alive }), page: null }
    await windows[index].store.read()
    await tick()
  }
  await launch(0)
  await launch(1)
  /** Every unique word that must be somewhere at the end; a later one at the same place may take its turn. */
  const typed = new Map<string, string>()
  let serial = 0
  for (let step = 0; step < 60; step++) {
    const index = random(2), at = windows[index], { store } = at, now = store.get().view
    switch (random(11)) {
      case 0: case 1: if (now) { const spot = random(now.sentences.length), words = `ask${++serial}!`, line = lines[spot]
        if (now.rev === rev) { const place = placeOf(now, spot, null); meant.set(words, line.who); store.decide(place, { kind: 'instruct', instruction: words }); const there = now.decisions.filter(item => item.span?.from.sentence === spot); for (const { choice } of there) typed.delete((choice as { instruction: string }).instruction); typed.set(words, 'ask') } } break
      case 2: case 3: if (now && now.rev === rev) { const spot = random(now.sentences.length), place = placeOf(now, spot, null), words = `half${++serial}!`
        // What the field shows is what is written over.
        const shown = store.field(place, 'ask')?.value
        if (shown) typed.delete(shown)
        store.type(place, 'ask', words); typed.set(words, 'field') } break
      case 4: if (now) { at.page ??= now.draft && now.draft.baseRev !== now.rev ? null : openPage(now, 'o'); if (at.page) { const words = `draft${++serial}!`; store.saveDraft(at.page, `${(at.page as EditPage & { typed?: string }).typed ?? (now.draft?.text ?? now.text)}\n- ${words}`); Object.assign(at.page, { typed: `${(at.page as EditPage & { typed?: string }).typed ?? (now.draft?.text ?? now.text)}\n- ${words}` }); typed.set(words, 'draft') } } break
      case 5: at.page = null; break
      case 6: case 8: case 9: foreign(); break
      case 7: offline = !offline; if (!offline) for (const { store: other } of windows) other.retry(); break
      default: if (!random(3)) await launch(index); else void store.read()
    }
    if (random(2)) await tick(random(3) * 600)
  }
  offline = false
  close(0)
  close(1)
  await launch(0)
  for (let round = 0; round < 6; round++) { windows[0].store.retry(); await tick(20_000) }
  // Every edit that met another one, or a newer text, is put together.
  for (let round = 0; round < 12; round++) {
    const { store } = windows[0], now = store.get()
    if (!now.clash && !(now.view!.draft && now.view!.draft.baseRev < rev)) break
    const merge = store.merge()
    store.keepDraft(merge ? settle(merge, () => 'mine') : undefined)
    await tick(5000)
  }
  const state = windows[0].store.get()
  const everywhere = JSON.stringify([state.unsent, state.held, state.clash, decisions, draft])
  const missing = [...typed.keys()].filter(words => !everywhere.includes(words))
  return { missing, wrong, state }
}
// A fixed set spread across the original seed range exercises interleavings
// alongside the targeted conflict and offline recovery tests in store.test.
it.each([1, 7, 13, 19, 31, 43, 59, 71, 83, 97, 109, 127, 139, 149])('nothing typed is lost, nothing lands on another sentence (%i)', async seed => {
  const { missing, wrong } = await session(seed * 7919)
  expect({ missing, wrong }).toEqual({ missing: [], wrong: [] })
})
