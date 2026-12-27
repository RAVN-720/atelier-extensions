import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PromptDecision, PromptTarget, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { promptSentences } from '../../../../../shared/prompt-spans'
import { CallError } from '@atelier-core/client/transport'
import type { WorkflowPagesAPI } from '../api'
import { placeOf, WHOLE, type Place } from './align'
import { openPage, type EditPage } from './page'
import { settle } from './merge'
import { PromptStore, promptStore, forgetPromptStores } from './store'

const TEXT = 'First do the work. Then check it.', target: PromptTarget = { kind: 'step', id: 's1' }
const cut = (text: string) => promptSentences(text).map(({ start, end }) => ({ start, end }))
const base = (extra: Partial<PromptView> = {}): PromptView => ({ target, text: TEXT, rev: 4, editable: true, score: null, scoreState: 'off', issues: [], sentences: cut(TEXT), originalLocale: 'en', translation: null, usedBy: [], decisions: [], dropped: [], draft: null, destinations: [], proposal: null, ...extra })
let ids = 0
const said = (instruction: string) => ({ kind: 'instruct' as const, instruction })
/** A host whose answers the test holds back, refuses or loses. */
function host(url = 'h') {
  const state = { view: base(), calls: [] as Array<{ name: string; input: any; id: string | undefined }>, gate: null as Promise<void> | null, fail: null as null | 'offline' | 'refused', done: new Map<string, unknown>() }
  const answer = (name: string, change: (input: any) => unknown) => async (input: any, id?: string) => {
    state.calls.push({ name, input, id })
    if (state.gate) await state.gate
    if (state.fail) throw new CallError(state.fail === 'refused' ? '提示詞最多 60000 字' : 'offline', state.fail === 'refused')
    // One accepted write per id.
    if (id && state.done.has(id)) return structuredClone({ ok: true, view: state.view })
    const result = structuredClone(change(input)) as { ok?: boolean }
    if (id && result.ok !== false) state.done.set(id, true)
    return result
  }
  const ok = () => ({ ok: true, view: state.view }), no = () => ({ ok: false, conflict: true, view: state.view })
  const other = (expected: number | null | undefined) => expected !== undefined && (state.view.draft?.savedAt ?? null) !== expected
  const api = {
    url, view: answer('view', () => state.view),
    decide: answer('decide', ({ issueId, span, decisionId, choice, expectedRev }) => {
      const { decisions, rev, text } = state.view
      if (expectedRev !== rev) return no()
      if (decisionId && choice && !decisions.some(item => item.id === decisionId)) throw new CallError('這個決定已經不在了', true)
      const quote = span && cut(text)[span.from.sentence]
      if (span && text.slice(quote.start, quote.end) !== span.quote) throw new CallError('選取的文字已經不同', true)
      const same = (item: PromptDecision) => decisionId ? item.id === decisionId : span && item.span?.from.sentence === span.from.sentence
      state.view = { ...state.view, decisions: [...decisions.filter(item => !same(item)), ...(choice ? [{ id: `d${++ids}`, issueId, span, choice, decidedAt: ids }] : [])] }
      return ok()
    }),
    saveDraft: answer('saveDraft', ({ text, locale, expectedRev, expectedDraft }) => {
      if (other(expectedDraft)) return no()
      state.view = { ...state.view, proposal: null, draft: { text, locale, baseRev: expectedRev, base: state.view.draft?.baseRev === expectedRev ? state.view.draft!.base : { rev: expectedRev, text: state.view.text, translated: null }, savedAt: ++ids, changed: [], added: 0 } }
      return expectedRev === state.view.rev ? ok() : no()
    }),
    discardDraft: answer('discardDraft', ({ expectedDraft }) => { if (other(expectedDraft)) return no(); state.view = { ...state.view, draft: null }; return ok() }),
    optimize: answer('optimize', () => { state.view = { ...state.view, proposal: { id: 'p1', baseRev: 4, state: 'ready', error: null, edits: [], handovers: [], skipped: [], scoreBefore: 1, scoreAfter: 2, createdAt: 1 } }; return state.view }),
    applyProposal: answer('applyProposal', () => { state.view = { ...state.view, rev: state.view.rev + 1, proposal: null, draft: null, decisions: [] }; return ok() }),
    dismissProposal: answer('dismissProposal', () => { state.view = { ...state.view, proposal: null }; return state.view }),
    seeDropped: answer('seeDropped', ({ ids }) => { state.view = { ...state.view, dropped: state.view.dropped.filter(item => !ids.includes(item.id)) }; return state.view }),
    undo: answer('undo', () => { state.view = { ...state.view, rev: state.view.rev + 1 }; return { ...ok(), note: '先前建立的任務還開著。' } })
  } as unknown as WorkflowPagesAPI
  const writes = () => state.calls.filter(call => call.name !== 'view')
  /** Somebody else writes. */
  const written = (text: string) => { state.view = { ...state.view, rev: state.view.rev + 1, text, sentences: cut(text) } }
  const words = () => state.view.decisions.map(item => [item.span?.quote ?? null, item.choice.kind === 'instruct' ? item.choice.instruction : item.choice.kind])
  return { state, api, writes, written, words }
}
type Host = ReturnType<typeof host>
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const kept = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  kept.clear()
  vi.stubGlobal('localStorage', { get length() { return kept.size }, key: (index: number) => [...kept.keys()][index] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) }, removeItem: (key: string) => { kept.delete(key) } })
})
afterEach(() => { forgetPromptStores(); vi.useRealTimers(); vi.unstubAllGlobals() })
async function open(it: Host = host()) { const store = promptStore(it.api, target); await store.read(); return { ...it, store } }
/** A window of its own on the same device. */
const alive = new Set<string>()
function windowed(it: Host, id: string) { alive.add(id); return new PromptStore(it.api, target, 'step:s1', { id, alive: async () => alive }) }
afterEach(() => alive.clear())
const sentence = (store: PromptStore, index: number): Place => placeOf(store.get().view!, index, null)
const page = (store: PromptStore): EditPage => openPage(store.get().view!, 'o')!
const stored = () => [...kept.keys()].filter(key => key.includes('/op/') || key.includes('/field/'))

it('releases past revisions when no field or pending write needs their sentences', async () => {
  const { store, written, state } = await open()
  for (let i = 0; i < 80; i++) {
    written('Revision ' + i + '.')
    await store.read()
  }
  expect([...store['texts'].keys()]).toEqual([state.view.rev])
})

it('a choice shows at once and goes out again, under the same id, until the host has answered', async () => {
  const { store, state, writes } = await open()
  state.fail = 'offline'
  store.decide(WHOLE, said('Shorter'))
  expect(store.get().view!.decisions[0].choice).toEqual(said('Shorter'))
  await tick(4000)
  expect(store.get().failure).toBe('waiting')
  expect(store.get().view!.decisions).toHaveLength(1)
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(state.view.decisions).toHaveLength(1)
  expect(new Set(writes().map(call => call.id)).size).toBe(1)
  expect(store.get().failure).toBeNull()
  expect(stored()).toEqual([])
})
it('a field is emptied by the answer, not by sending it, and not when it was written on', async () => {
  const { store, state } = await open()
  let free = () => {}
  state.gate = new Promise(resolve => { free = resolve })
  store.type(WHOLE, 'ask', 'Shorter')
  store.decide(WHOLE, said('Shorter'), store.field(WHOLE, 'ask')!.id)
  await tick()
  expect(store.field(WHOLE, 'ask')!.value).toBe('Shorter')
  store.type(WHOLE, 'ask', 'Shorter please')
  free()
  await tick()
  expect(store.field(WHOLE, 'ask')!.value).toBe('Shorter please')
  state.gate = null
  store.decide(WHOLE, said('Shorter please'), store.field(WHOLE, 'ask')!.id)
  await tick()
  expect(store.field(WHOLE, 'ask')).toBeUndefined()
})
it('Enter twice asks once, and what is asked is added to what was asked before', async () => {
  const { store, words } = await open()
  for (const instruction of ['one', 'two']) {
    store.type(WHOLE, 'ask', instruction)
    const { id } = store.field(WHOLE, 'ask')!
    store.decide(WHOLE, said(instruction), id)
    store.decide(WHOLE, said(instruction), id)
    await tick()
  }
  expect(words()).toEqual([[null, 'one'], [null, 'two']])
})
it.each([false, true])('what waits survives a restart of the app, and is sent to no other host (window locks: %s)', async locksAvailable => {
  // A real app restart releases its Web Locks. Clearing the store cache alone
  // leaves the test runner's native locks alive on newer Node versions.
  const held = new Set<string>()
  vi.stubGlobal('navigator', locksAvailable ? { locks: {
    request: async (name: string, callback: () => unknown) => {
      held.add(name)
      try { return await callback() } finally { held.delete(name) }
    },
    query: async () => ({ held: [...held].map(name => ({ name })) })
  } } : {})
  const first = await open(host('one'))
  first.state.fail = 'offline'
  first.store.type(sentence(first.store, 1), 'ask', 'half a thou')
  first.store.saveDraft(page(first.store), 'Typed offline.')
  await tick(1)
  forgetPromptStores()
  held.clear() // The old app process has ended.
  const elsewhere = promptStore(host('two').api, target)
  await elsewhere.read()
  expect(elsewhere.get().unsent).toEqual([])
  const second = host('one'), again = promptStore(second.api, target)
  await again.read()
  expect(again.field(sentence(again, 1), 'ask')!.value).toBe('half a thou')
  expect(again.get().view!.draft!.text).toBe('Typed offline.')
  await tick(1)
  expect(second.state.view.draft!.text).toBe('Typed offline.')
})
it('an answer never puts back what a later choice replaced, and only the newest one about a place is sent', async () => {
  const { store, state, writes } = await open()
  let free = () => {}
  state.gate = new Promise(resolve => { free = resolve })
  for (const instruction of ['a', 'b', 'c']) store.decide(sentence(store, 0), said(instruction))
  const seen: unknown[] = []
  store.subscribe(() => seen.push((store.get().view!.decisions[0]?.choice as any)?.instruction))
  free()
  state.gate = null
  await tick()
  expect(writes().map(call => call.input.choice.instruction)).toEqual(['a', 'c'])
  expect(new Set(seen)).toEqual(new Set(['c']))
})
it('a read that began before a write was answered does not undo it', async () => {
  const { store, state } = await open()
  let free = () => {}
  const old = structuredClone(state.view), inner = store as any, real = inner.api.view
  inner.api.view = async () => { await new Promise<void>(resolve => { free = resolve }); inner.api.view = real; return old }
  const reading = store.read()
  await tick()
  store.decide(WHOLE, said('a'))
  await tick()
  free()
  await reading
  await tick()
  expect(store.get().view!.decisions).toHaveLength(1)
})
it('優化 and 套用 pressed twice run once, and 套用 can be undone until the next change', async () => {
  const { store, writes } = await open()
  store.optimize()
  store.optimize()
  await tick()
  store.apply()
  store.apply()
  await tick()
  expect(writes().map(call => call.name)).toEqual(['optimize', 'applyProposal'])
  expect(store.get()).toMatchObject({ applied: true, undoable: 5 })
  await tick(3100)
  expect(store.get()).toMatchObject({ applied: false, undoable: 5 })
  store.undo()
  await tick()
  expect(writes().at(-1)).toMatchObject({ name: 'undo', input: { rev: 5 } })
  expect(store.get()).toMatchObject({ undoable: null, note: '先前建立的任務還開著。' })
})
it('a change written meanwhile is not carried out with the old proposal', async () => {
  const { store, writes } = await open()
  store.optimize()
  await tick()
  store.saveDraft(page(store), 'Typed while the change was shown.')
  store.apply()
  await tick()
  expect(writes().map(call => call.name)).toEqual(['optimize', 'saveDraft'])
})

// ─── Newer texts ─────────────────────────────────────────────────────────────

it('a choice made while the host was away finds its sentence in the newer text', async () => {
  const { store, state, written, words } = await open()
  state.fail = 'offline'
  store.decide(sentence(store, 0), { kind: 'delete' })
  store.decide(sentence(store, 1), said('slower'))
  store.decide(WHOLE, said('whole'))
  written('Lead. ' + TEXT)
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(words()).toEqual([['First do the work.', 'delete'], ['Then check it.', 'slower'], [null, 'whole']])
  expect(state.view.decisions.map(item => item.span?.from.sentence)).toEqual([1, 2, undefined])
  expect(store.get().held).toEqual([])
})
it('of two sentences that read the same it is the right one, or the person is asked', async () => {
  const it = host()
  it.written('- Run tests.\n- Alpha.\n- Run tests.\n- Beta.')
  const { store, state, written, words } = await open(it)
  state.fail = 'offline'
  store.decide(sentence(store, 2), { kind: 'delete' })
  written('- Zero.\n- Run tests.\n- Alpha.\n- Run tests.\n- Beta.')
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(state.view.decisions.map(item => item.span?.from.sentence)).toEqual([3])
  state.view = { ...state.view, decisions: [] }
  state.fail = 'offline'
  await store.read()
  store.decide(sentence(store, 1), { kind: 'keep' })
  written('- Zero.\n- Run tests.\n- Run tests.\n- Alpha.\n- Run tests.\n- Beta.')
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(words()).toEqual([])
  expect(store.get().held).toMatchObject([{ quote: 'Run tests.', why: 'unsure', spots: [1, 2, 4] }])
  expect([...store['texts'].keys()]).toEqual([state.view.rev - 1, state.view.rev])
  store.settleAt(store.get().held[0].id, 2)
  await tick()
  expect(state.view.decisions.map(item => [item.choice.kind, item.span?.from.sentence])).toEqual([['keep', 2]])
  expect([...store['texts'].keys()]).toEqual([state.view.rev])
  expect(store.get().held).toEqual([])
})
it('a choice whose sentence is gone is listed with its quote, and never sent about another one', async () => {
  const { store, state, written, words } = await open()
  state.fail = 'offline'
  store.decide(sentence(store, 0), { kind: 'delete' })
  store.decide(sentence(store, 1), said('slower'))
  written('Something else. And more.')
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(words()).toEqual([])
  expect(store.get().held.map(item => [item.choice.kind, item.quote, item.why])).toEqual([['delete', 'First do the work.', 'gone'], ['instruct', 'Then check it.', 'gone']])
  const [gone, asked] = store.get().held
  store.dropHeld(gone.id)
  store.rescue(asked.id, (quote, words) => `「${quote}」：${words}`)
  await tick()
  expect(words()).toEqual([[null, '「Then check it.」：slower']])
  expect(store.get().held).toEqual([])
  expect(stored()).toEqual([])
})
it('half-typed words follow their sentence, and are within reach when it is gone', async () => {
  const { store, written, words, state } = await open()
  store.type(sentence(store, 1), 'ask', 'only once')
  written('Lead. ' + TEXT)
  await store.read()
  expect(store.field(sentence(store, 2), 'ask')!.value).toBe('only once')
  const before = state.view.text
  written('Lead. First do the work. Then check it twice.')
  await store.read()
  expect(store.field(sentence(store, 2), 'ask')).toBeUndefined()
  expect(store.get().unsent).toMatchObject([{ value: 'only once', quote: 'Then check it.', why: 'gone' }])
  // It is back when its sentence is.
  written(before)
  await store.read()
  expect(store.field(sentence(store, 2), 'ask')!.value).toBe('only once')
  written('Lead. Nothing of it.')
  await store.read()
  const [lost] = store.get().unsent
  store.retype(lost.id, 'only once, please')
  store.rescue(lost.id, (quote, text) => `「${quote}」：${text}`)
  await tick()
  expect(words()).toEqual([[null, '「Then check it.」：only once, please']])
  expect(store.get().unsent).toEqual([])
})
it('half-typed words belong to their place, not to its words', async () => {
  const it = host()
  it.written('Run the tests. Report the tests.')
  const { store } = await open(it), span = (index: number, from: number): Place => ({ kind: 'span', span: { from: { sentence: index, offset: from }, to: { sentence: index, offset: from + 5 }, locale: null, quote: 'tests' } })
  store.type(span(0, 8), 'ask', 'half')
  expect(store.field(span(1, 11), 'ask')).toBeUndefined()
  expect(store.field(span(0, 8), 'ask')!.value).toBe('half')
})
// ─── Two edits that meet ─────────────────────────────────────────────────────

it.each([['', ''], ['# Head\n\n', '\n\n']])('an edit that meets another one never replaces it: both stay until the person says (%j, %j)', async (head, lead) => {
  const it = host(), p = windowed(it, 'p'), q = windowed(it, 'q')
  it.written(head + 'First do the work. Then check it.')
  await p.read()
  await q.read()
  const onP = page(p), onQ = page(q)
  p.saveDraft(onP, head + 'First do all the work. Then check it.')
  await tick()
  q.saveDraft(onQ, lead + 'First do the work. Then check it twice.')
  await tick()
  expect(it.state.view.draft!.text).toBe(head + 'First do all the work. Then check it.')
  expect(q.get()).toMatchObject({ clash: { text: lead + 'First do the work. Then check it twice.' }, view: { draft: { text: head + 'First do all the work. Then check it.' } } })
  // It grows while it waits, and nothing is sent.
  const sent = it.writes().length
  q.saveDraft(onQ, lead + 'First do the work. Then check it three times.')
  await tick(5000)
  expect(it.writes()).toHaveLength(sent)
  const merge = q.merge()!
  expect(merge.conflicts).toEqual([])
  q.keepDraft(settle(merge, () => 'mine'))
  await tick()
  expect(it.state.view.draft!.text).toBe(lead + 'First do all the work. Then check it three times.')
  expect(q.get().clash).toBeNull()
})
it('a window that took its own typing back takes nothing of the other one', async () => {
  const it = host(), p = windowed(it, 'p'), q = windowed(it, 'q')
  await p.read()
  await q.read()
  const onQ = page(q)
  p.saveDraft(page(p), 'A long paragraph from p.')
  await tick()
  await q.read()
  q.saveDraft(onQ, null)
  await tick()
  expect(it.state.view.draft!.text).toBe('A long paragraph from p.')
  expect(q.get().clash).toBeNull()
})
it('an edit written offline meets the one another device saved, also after a restart', async () => {
  const it = host(), p = windowed(it, 'p')
  await p.read()
  it.state.fail = 'offline'
  p.saveDraft(page(p), 'Offline words.')
  await tick(1)
  alive.delete('p')
  it.state.fail = null
  it.state.view = { ...it.state.view, draft: { text: 'Phone words.', locale: null, savedAt: 99, baseRev: 4, base: { rev: 4, text: TEXT, translated: null }, changed: [], added: 0 } }
  const again = windowed(it, 'r')
  await again.read()
  await tick()
  expect(it.state.view.draft!.text).toBe('Phone words.')
  expect(again.get().clash).toMatchObject({ text: 'Offline words.' })
  alive.delete('r')
  const third = windowed(it, 's')
  await third.read()
  expect(third.get().clash).toMatchObject({ text: 'Offline words.' })
  third.discardDraft()
  await tick()
  expect(it.state.view.draft!.text).toBe('Phone words.')
  expect(stored()).toEqual([])
})
it('edits several windows left are put together one after another, none is dropped for another', async () => {
  const it = host()
  it.state.fail = 'offline'
  for (const [id, text] of [['p', 'First do all the work. Then check it.'], ['q', 'First do the work. Then check it twice.'], ['r', 'First do the work. Then check it. And report.']]) {
    const store = windowed(it, id)
    it.state.fail = null
    await store.read()
    it.state.fail = 'offline'
    store.saveDraft(page(store), text)
    await tick(1)
  }
  alive.clear()
  it.state.fail = null
  const last = windowed(it, 'last')
  await last.read()
  await tick()
  for (let round = 0; round < 2; round++) {
    expect(last.get().clash).not.toBeNull()
    last.keepDraft(settle(last.merge()!, () => 'mine'))
    await tick()
  }
  expect(last.get().clash).toBeNull()
  expect(it.state.view.draft!.text).toBe('First do all the work. Then check it twice. And report.')
  expect(stored()).toEqual([])
})
it('用我的 puts only the person’s changes on the newest text, and asks where both changed the same words', async () => {
  const { store, state, written } = await open(), on = page(store)
  store.saveDraft(on, 'First do the work. Then check it twice. And report.')
  await tick()
  written('Read first. First do the work. Then check it.')
  await store.read()
  let merge = store.merge()!
  expect(merge.conflicts).toEqual([])
  store.keepDraft(settle(merge, () => 'mine'))
  await tick()
  expect(state.view.draft).toMatchObject({ text: 'Read first. First do the work. Then check it twice. And report.', baseRev: 5 })
  written('Read first. First do the work. Then check it slowly.')
  await store.read()
  merge = store.merge()!
  expect(merge.conflicts).toEqual([{ mine: 'Then check it twice.', theirs: 'Then check it slowly.' }])
})

// ─── What is kept on the device ──────────────────────────────────────────────

it('two windows never overwrite what the other has not sent', async () => {
  const it = host(), p = windowed(it, 'p'), q = windowed(it, 'q')
  await p.read()
  await q.read()
  it.state.fail = 'offline'
  p.type(sentence(p, 0), 'ask', 'P half')
  p.saveDraft(page(p), 'P draft.')
  q.type(sentence(q, 0), 'ask', 'Q half')
  q.type(sentence(q, 1), 'ask', 'Q other')
  q.saveDraft(page(q), 'Q draft.')
  await tick(1)
  expect(q.get().unsent.map(item => item.value)).toEqual(['Q half', 'Q other'])
  // p is gone; q looks again and finds what it left, beside its own.
  alive.delete('p')
  it.state.fail = null
  await q.read()
  expect(q.get().unsent.map(item => item.value).sort()).toEqual(['P half', 'Q half', 'Q other'])
  const resumed = q.get().unsent.find(item => item.value === 'Q half')!
  q.resumeField(resumed.id)
  expect(q.field(sentence(q, 0), 'ask')?.id).toBe(resumed.id)
  const r = windowed(it, 'r')
  await r.read()
  r.type(sentence(r, 0), 'ask', 'R late')
  alive.delete('r')
  await q.read()
  expect(q.field(sentence(q, 0), 'ask')?.id).toBe(resumed.id)
  q.type(sentence(q, 0), 'ask', 'Q continued')
  expect(q.get().unsent.map(item => item.value).sort()).toEqual(['P half', 'Q continued', 'Q other', 'R late'])
  q.decide(sentence(q, 0), said('Q continued'), resumed.id)
  q.retry()
  await tick(20_000)
  expect(q.get().unsent.map(item => item.value).sort()).toEqual(['P half', 'Q other', 'R late'])
  q.type(sentence(q, 1), 'ask', null)
  expect(kept.size).toBeGreaterThan(0)
})
it('what an open window has waiting is sent by that window alone', async () => {
  const it = host(), p = windowed(it, 'p')
  await p.read()
  it.state.fail = 'offline'
  p.saveDraft(page(p), 'Old.')
  const q = windowed(it, 'q')
  it.state.fail = null
  await q.read()
  await tick(1)
  expect(it.writes().filter(call => call.name === 'saveDraft')).toHaveLength(1)
  p.saveDraft(page(p), 'New.')
  p.retry()
  await tick(20_000)
  q.retry()
  await tick(20_000)
  expect(it.state.view.draft!.text).toBe('New.')
})
it('what the first version kept goes on, at its sentence where that stands once', async () => {
  kept.set('atelier.workflow-prompt.unsent.v1/h/step:s1', JSON.stringify({
    ops: [{ id: 'a', at: 1, rev: 4, tries: 0, op: { kind: 'decide', issueId: null, span: null, choice: said('whole'), field: null } }, { id: 'b', at: 2, rev: 4, tries: 0, op: { kind: 'draft', text: 'Old draft.', locale: null } }],
    fields: { whole: 'half whole', 'sentence:0:Then check it./ask': 'half card', 'selection::nowhere now/edit': 'half selection' }
  }))
  const { store, state, words } = await open()
  await tick()
  expect(words()).toEqual([[null, 'whole']])
  expect(state.view.draft!.text).toBe('Old draft.')
  expect(store.field(WHOLE, 'ask')!.value).toBe('half whole')
  expect(store.field(sentence(store, 1), 'ask')!.value).toBe('half card')
  expect(store.get().unsent.find(item => item.part === 'edit')).toMatchObject({ value: 'half selection', quote: 'nowhere now', why: 'gone' })
})
it('a device without room keeps it in memory', async () => {
  const { store, state } = await open()
  vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error('full') } })
  state.fail = 'offline'
  store.saveDraft(page(store), 'In memory.')
  await tick(1)
  state.fail = null
  store.retry()
  await tick(20_000)
  expect(state.view.draft!.text).toBe('In memory.')
})

it.each(['o', 'p'] as const)('sends the frozen translation snapshot only for translated drafts (%s)', async language => {
  const it = host(), shown = ['第一句。接著。', '第二句。']
  it.state.view = base({ translation: { locale: 'zh-TW', state: 'fresh', sentences: shown, issueRanges: {} } })
  const { store } = await open(it), editing = openPage(store.get().view!, language)!
  // A refresh after the editor opened must not replace what the person edited.
  it.state.view.translation!.sentences = ['新第一句。', '新第二句。']
  await store.read()
  store.saveDraft(editing, language === 'p' ? '第一句。接著。 改第二句。' : 'First do it. Then check it.')
  await tick()
  const input = it.writes().find(call => call.name === 'saveDraft')!.input
  if (language === 'p') expect(input.baseSentences).toEqual(shown)
  else expect(input).not.toHaveProperty('baseSentences')
})
