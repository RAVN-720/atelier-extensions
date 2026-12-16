import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockApi } from '@atelier-core/renderer/mock-api'
import { CallError } from '@atelier-core/client/transport'
import { workflowAPI, WorkflowEnvironment } from '@atelier-core/client/screens/workflows/environment'
import type { WorkspaceClient } from '@atelier-core/client/transport'
import { WorkflowPage } from '@atelier-core/client/screens/workflows/pages/WorkflowPage'

import { forgetPromptStores } from '../view/client/screens/workflows/pages/prompt/store'
vi.mock('@atelier-core/client/screens/workflows/pages/prompt/PromptPane', async () => import('../view/client/screens/workflows/pages/prompt/PromptPane'))
vi.mock('@atelier-core/client/screens/workflows/pages/prompt/PhonePrompt', async () => import('../view/client/screens/workflows/pages/prompt/PhonePrompt'))
// The pane renders inside the host page here, so it shares the host's Escape layers (in the app it runs in its own view document).
vi.mock('../view/client/screens/workflows/pages/escape', async () => import('@atelier-core/client/screens/workflows/pages/escape'))

const reducedMotion = { on: false }
beforeEach(() => {
  reducedMotion.on = false
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reducedMotion.on && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
})
afterEach(() => { cleanup(); forgetPromptStores(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** The host shows scores and this package's prompt pane only while the extension's prompt view is installed; PromptPane is mocked to the package source above. */
const promptView = { id: 'atelier-workflow-optimizer.prompt', version: '0.0.0-test' }

/** The page inside a panel, over the preview's own sample. */
function setup({ locales = ['zh-TW'], reply, canEdit = true, canEditPrompts = canEdit }: { locales?: string[]; reply?: (path: string, input: unknown, next: () => Promise<unknown>) => Promise<unknown>; canEdit?: boolean; canEditPrompts?: boolean } = {}) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(locales)
  const api = createMockApi(), calls: Array<{ path: string; input: any }> = []
  const send = async (path: string, input: unknown) => {
    const answer = await api.workspace.call(path, input, crypto.randomUUID())
    if (!answer.ok) throw new Error(answer.message)
    return answer.result
  }
  const client = { connection: { url: 'preview' }, call: async (path: string, input: unknown) => { calls.push({ path, input }); return reply ? reply(path, input, () => send(path, input)) : send(path, input) } } as unknown as WorkspaceClient
  const onClose = vi.fn(), onEscape = vi.fn()
  const tree = (revision: number, disabled = false, unavailable = false) => <section className="mobile-shell workspace-panel" onKeyDown={event => event.key === 'Escape' && onEscape()}><header>panel</header><main><WorkflowEnvironment value={{ api: { workflow: workflowAPI(client) }, client, promptView, canEdit, canEditPrompts, disabled, unavailable, projects: [], tasks: [], revision, openTask: () => {}, pendingPrefix: '' }}><WorkflowPage workflowId="wp" onClose={onClose}/></WorkflowEnvironment></main></section>
  const view = render(tree(1))
  return { api, calls, onClose, onEscape, again: () => render(tree(1)), rerender: (revision: number, disabled = false, unavailable = false) => view.rerender(tree(revision, disabled, unavailable)) }
}
const stage = () => document.querySelector<HTMLElement>('.wfp-page:not([hidden])')!
const emblem = (name: string) => screen.findByRole('button', { name })
const pane = () => document.querySelector<HTMLElement>('.wfp-pane[data-in]')!
const openSkill = async (name: RegExp) => {
  fireEvent.click(await emblem('開發'))
  fireEvent.click(await screen.findByRole('button', { name }))
  await waitFor(() => expect(pane().querySelector('.wfp-article')).not.toBeNull())
}
const mark = (index: number) => pane().querySelector<HTMLElement>(`.wfp-article[data-in]:not(.wfp-editor) [data-i="${index}"] .pe-mark`)!
const note = () => pane().querySelector<HTMLElement>('.wfp-note[data-on]')
const plan = () => pane().querySelector('.wfp-plan')!.textContent

it('covers the panel, which is out of reach underneath, and gives it back', async () => {
  const { onClose } = setup()
  await emblem('開發')
  expect(stage().closest('.mobile-shell')).not.toBeNull()
  expect(document.querySelector('main')).toHaveAttribute('inert')
  fireEvent.click(screen.getByRole('button', { name: '關閉' }))
  expect(onClose).toHaveBeenCalled()
  cleanup()
})

it('goes from the graph into a step and a skill and back, keeping the same emblem', async () => {
  setup()
  const dev = await emblem('開發')
  expect(stage().dataset.view).toBe('graph')
  expect(screen.getByText('6 個步驟，9 個技能，3 個可優化', { exact: false })).toBeInTheDocument()
  fireEvent.click(dev)
  expect(stage().dataset).toMatchObject({ view: 'step', tab: '0' })
  fireEvent.click(screen.getByRole('button', { name: '驗證與交付，評分 69' }))
  expect(stage().dataset.view).toBe('skill')
  expect(pane().querySelector('h1')!.textContent).toBe('驗證與交付')
  expect(dev.isConnected).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(stage().dataset.view).toBe('step')
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(stage().dataset.view).toBe('graph')
  expect(await emblem('開發')).toBe(dev)
})

it('follows the lines with the arrow keys and leaves one level at a time with Escape', async () => {
  const { onClose, onEscape } = setup()
  const dev = await emblem('開發')
  act(() => dev.focus())
  fireEvent.keyDown(dev, { key: 'ArrowRight' })
  expect(document.activeElement).toHaveAttribute('aria-label', '審查')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toHaveAttribute('aria-label', '部署確認')
  fireEvent.keyDown(document.activeElement!, { key: 'Home' })
  expect(document.activeElement).toBe(dev)
  fireEvent.click(dev)
  fireEvent.keyDown(dev, { key: 'Escape' })
  expect(stage().dataset.view).toBe('graph')
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.keyDown(dev, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
  expect(onEscape).not.toHaveBeenCalled()
})

it('keeps a pinched phone step under the fingers below a top safe area', async () => {
  vi.stubGlobal('DOMMatrix', class { a: number; e: number; f: number; constructor(shown: string) { const [, x, y, z] = /translate3d\((\S+)px, (\S+)px, 0\S*\) scale\((\S+)\)/.exec(shown)!.map(Number); this.e = x; this.f = y; this.a = z } })
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390)
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
  try {
    setup()
    const dev = await emblem('開發'), layer = dev.parentElement!
    // An iPhone's notch: the step layer starts 59px below the page top.
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 59, width: 390, height: 241 }))
    const centre = () => { const [x, y] = dev.style.transform.match(/-?[\d.]+(?=px)/g)!.map(Number); return { x: x + 125, y: y + 125 + 59 } }
    const at = centre(), viewport = document.querySelector('.wfp-viewport')!
    const touch = (type: string, pointerId: number, clientX: number) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: at.y }); Object.assign(event, { pointerId, pointerType: 'touch' }); fireEvent(viewport, event) }
    touch('pointerdown', 1, at.x - 50)
    touch('pointerdown', 2, at.x + 50)
    touch('pointermove', 1, at.x - 60)
    touch('pointermove', 2, at.x + 60)
    expect(centre().y).toBeCloseTo(at.y, 1)
  } finally { width.mockRestore(); height.mockRestore() }
})

it('writes the model level and the runner of a step, and takes a failed one back', async () => {
  let fail = false
  const { calls } = setup({ reply: async (path, _input, next) => { if (fail && path === 'workflow.nodeUpdate') throw new Error('no'); return next() } })
  fireEvent.click(await emblem('開發'))
  fireEvent.click(screen.getByRole('button', { name: '模型' }))
  const tiers = () => [...document.querySelectorAll('.ui-segments[data-layout="tiles"] button')].map(button => button.getAttribute('aria-pressed'))
  expect(tiers()).toEqual(['true', 'false', 'false'])
  fireEvent.click(document.querySelectorAll('.ui-segments[data-layout="tiles"] button')[1])
  expect(tiers()).toEqual(['false', 'true', 'false'])
  await waitFor(() => expect(calls.find(call => call.path === 'workflow.nodeUpdate')!.input).toEqual({ id: 'wp-dev', modelTier: 'light' }))
  fail = true
  fireEvent.click(document.querySelectorAll('.ui-segments[data-layout="tiles"] button')[0])
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('存不進去'))
  expect(tiers()).toEqual(['false', 'true', 'false'])
})

it.each([
  ['desktop', 'pinned'],
  ['phone', 'light']
] as const)('shows the inherited stage default on %s when it is %s', async (layout, inherited) => {
  const width = layout === 'phone' ? vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390) : null
  try {
    const { calls } = setup({ reply: async (path, _input, next) => {
      const result = await next() as any
      if (path === 'modelSettings.get') result.stageDefaults = { claude: inherited === 'light' ? { tier: 'light', model: null } : { tier: null, model: 'claude-opus-5-5' }, codex: { tier: 'main', model: null } }
      if (path === 'workflow.get') Object.assign(result.nodes.find((item: any) => item.id === 'wp-dev'), { modelTier: null, model: null })
      return result
    } })
    fireEvent.click(await emblem('開發'))
    if (layout === 'phone') await waitFor(() => expect(document.querySelector('.wfp-phone-head p')).toHaveTextContent(inherited === 'light' ? '輕量' : '指定'))
    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    const tiers = () => [...document.querySelectorAll('.ui-segments[data-layout="tiles"] button')]
    await waitFor(() => expect(tiers().map(button => button.getAttribute('aria-pressed'))).toEqual(inherited === 'light' ? ['false', 'true', 'false'] : ['false', 'false', 'true']))
    if (inherited === 'pinned') expect(tiers()[2]).toHaveTextContent('Opus 5.5')
    fireEvent.click(tiers()[0])
    await waitFor(() => expect(calls.filter(call => call.path === 'workflow.nodeUpdate').at(-1)?.input).toEqual({ id: 'wp-dev', modelTier: 'main' }))
  } finally { width?.mockRestore() }
})

it.each(['refused', 'unreadable'] as const)('keeps model edits blocked until a %s settings read recovers', async failure => {
  let broken = true
  const { calls } = setup({ reply: async (path, _input, next) => {
    if (path !== 'modelSettings.get') return next()
    if (broken && failure === 'refused') throw new Error('settings offline')
    const result = await next() as any
    return { ...result, unreadable: broken }
  } })
  fireEvent.click(await emblem('開發'))
  fireEvent.click(screen.getByRole('button', { name: '模型' }))
  const tab = () => document.querySelector<HTMLElement>('.wfp-tab[data-in]')!
  await waitFor(() => expect(within(tab()).getByRole('status')).toBeInTheDocument())
  const tiers = () => [...tab().querySelectorAll('.ui-segments[data-layout="tiles"] button')]
  fireEvent.click(tiers()[1])
  expect(calls.filter(call => call.path === 'workflow.nodeUpdate')).toHaveLength(0)
  expect(within(tab()).getByRole('button', { name: /等待/ })).not.toBeDisabled()
  broken = false
  fireEvent.click(within(tab()).getByRole('button', { name: '重試' }))
  await waitFor(() => expect(tiers()[1]).not.toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(tiers()[1])
  await waitFor(() => expect(calls.filter(call => call.path === 'workflow.nodeUpdate').at(-1)?.input).toEqual({ id: 'wp-dev', modelTier: 'light' }))
})

it('keeps what is on screen while it refreshes and while the host is away', async () => {
  let broken = false
  const { rerender } = setup({ reply: async (_path, _input, next) => { if (broken) throw new Error('offline'); return next() } })
  const dev = await emblem('開發')
  broken = true
  rerender(2, true, true)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(await emblem('開發')).toBe(dev)
  expect(screen.getAllByRole('status').some(status => status.textContent === '離線')).toBe(true)
})

it('anchors the selected words in an isolated prompt and sends only that span', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  // In the sandbox the host workflow page is outside the document.
  document.querySelector('.wfp-page')?.classList.remove('wfp-page')
  const layer = pane().querySelector<HTMLElement>('.wfp-prompt')!
  Object.defineProperties(layer, { offsetWidth: { value: 900 }, offsetHeight: { value: 660 } })
  const article = mark(3).closest('.wfp-article')!
  Object.defineProperties(article, { offsetLeft: { value: 350 }, offsetWidth: { value: 500 }, offsetTop: { value: 132 } })
  const word = document.createTreeWalker(mark(3), NodeFilter.SHOW_TEXT).nextNode()!
  const previous = Range.prototype.getClientRects
  Range.prototype.getClientRects = () => [new DOMRect(380, 220, 58, 24)] as unknown as DOMRectList
  try {
    getSelection()!.setBaseAndExtent(word, 0, word, 2)
    fireEvent(document, new Event('selectionchange'))
    await waitFor(() => expect(layer.querySelector('.wfp-selection .wfp-note')).toHaveStyle({ left: '368px', top: '252px' }))
    const ask = layer.querySelector<HTMLInputElement>('.wfp-selection input')!
    fireEvent.change(ask, { target: { value: '只改這兩個字' } })
    fireEvent.keyDown(ask, { key: 'Enter' })
    await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.decide')?.input).toMatchObject({
      choice: { kind: 'instruct', instruction: '只改這兩個字' }, span: { quote: word.textContent!.slice(0, 2) }
    }))
  } finally {
    Range.prototype.getClientRects = previous
    getSelection()?.removeAllRanges()
  }
})

it('opens a card for any sentence, and sends an instruction with Enter but not while composing', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  fireEvent.click(mark(3))
  const ask = within(note()!).getByRole('textbox', { name: '告訴 agent 這一句要怎麼調整' })
  fireEvent.change(ask, { target: { value: '只看改到的檔案' } })
  fireEvent.compositionStart(ask)
  fireEvent.keyDown(ask, { key: 'Enter' })
  expect(calls.some(call => call.path === 'workflowPrompt.decide')).toBe(false)
  fireEvent.compositionEnd(ask)
  fireEvent.keyDown(ask, { key: 'Enter' })
  expect(plan()).toBe('1 項照你的決定，5 項自動')
  await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.decide')!.input).toMatchObject({ issueId: null, choice: { kind: 'instruct', instruction: '只看改到的檔案' }, span: { from: { sentence: 3, offset: 0 }, locale: null } }))
})

it('runs 優化, shows the change first and applies it on the second press', async () => {
  setup()
  await openSkill(/^驗證與交付/)
  const press = () => fireEvent.click(pane().querySelector('.wfp-cta')!), label = () => pane().querySelector('.wfp-cta span')!.textContent
  press()
  expect(label()).toBe('正在改寫')
  await waitFor(() => expect(label()).toBe('套用（69 → 98）'), { timeout: 4000 })
  expect(pane().querySelector('.wfp-total b')!.textContent).toBe('69')
  expect(pane().querySelectorAll('.wfp-article[data-in] [data-change="cut"]')).toHaveLength(4)
  press()
  await waitFor(() => expect(label()).toBe('已套用'))
  expect(pane().querySelector('.wfp-total b')!.textContent).toBe('98')
})

it('edits the page itself: reads it after a pause, never while composing', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  fireEvent.click(pane().querySelector('.wfp-edit')!)
  const editor = within(pane()).getByRole('textbox', { name: '編輯提示詞' }), row = editor.querySelector('[data-i="3"]')!
  expect(editor.querySelectorAll('.pe-mark:not([data-kind="plain"])')).toHaveLength(5)
  fireEvent.compositionStart(editor)
  row.append(' 只看')
  fireEvent.input(editor)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })
  expect(plan()).toBe('5 項自動')
  fireEvent.compositionEnd(editor)
  await waitFor(() => expect(plan()).toBe('1 項照你的決定，5 項自動'))
  expect(row.isConnected).toBe(true)
  await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.saveDraft')!.input).toMatchObject({ locale: 'zh-TW', text: expect.stringContaining('修正所有錯誤。 只看') }))
})

it('a pinned workflow is read only: reasons stay, nothing offers to write', async () => {
  setup({ reply: async (path, _input, next) => { const result = await next() as any; if (path === 'workflowPrompt.view') result.editable = false; if (path === 'workflowPrompt.overview') for (const step of result.steps) for (const skill of step.skills) skill.editable = false; return result } })
  await openSkill(/^驗證與交付/)
  expect(pane().querySelector('.wfp-edit, .wfp-compose, .wfp-cta')).toBeNull()
  expect(pane().querySelector('.wfp-total b')!.textContent).toBe('69')
  fireEvent.click(mark(5))
  expect(note()).toHaveTextContent('不要發佈')
  expect(note()!.querySelector('.wfp-choices, .wfp-ask')).toBeNull()
  fireEvent.click(mark(3))
  expect(note()).not.toHaveAccessibleName('這一句')
  fireEvent.click(within(pane()).getByRole('button', { name: '版本' }))
  await waitFor(() => expect(pane().querySelectorAll('.wfp-version')).toHaveLength(4))
  expect(screen.queryByRole('button', { name: '還原到這一版' })).toBeNull()
})

it('an edit under a newer text is kept against the text it was opened on', async () => {
  let newer = false
  const { calls, rerender } = setup({ reply: async (path, _input, next) => {
    const result = await next() as any
    if (path === 'workflowPrompt.view' && newer && result.target.id === 'sk-verify-and-ship') { result.rev += 1; result.text = result.text.replace('- Run the full', '- New first.\n- Run the full') }
    return result
  } })
  await openSkill(/^驗證與交付/)
  const rev = calls.length
  fireEvent.click(pane().querySelector('.wfp-edit')!)
  const row = pane().querySelector('.wfp-editor [data-i="3"]')!
  newer = true
  rerender(2)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
  expect(rev).toBeGreaterThan(0)
  row.append(' 只看')
  fireEvent.input(pane().querySelector('.wfp-editor')!)
  await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.saveDraft')).toBeTruthy(), { timeout: 2000 })
  const { input } = calls.find(call => call.path === 'workflowPrompt.saveDraft')!
  expect(input.text).not.toContain('New first.')
  expect(input.text).toContain('修正所有錯誤。 只看')
})

// ─── What must not get lost ──────────────────────────────────────────────────

const editor = () => document.querySelector<HTMLElement>('.wfp-editor[data-in]')!
/** Types at the end of a sentence, as a browser announces it. */
const typeAt = (index: number, words: string) => {
  const row = editor().querySelector(`[data-i="${index}"]`)!, walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  let last = walker.nextNode()!
  for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node
  getSelection()!.setBaseAndExtent(last, last.textContent!.length, last, last.textContent!.length)
  act(() => { editor().dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: words, bubbles: true, cancelable: true })) })
}
const edit = () => fireEvent.click(pane().querySelector('.wfp-edit')!)
const cta = () => pane().querySelector<HTMLElement>('.wfp-cta')!
const refuse = (definitive: boolean) => { throw new CallError('no', definitive) }
const saved = (calls: Array<{ path: string; input: any }>) => calls.filter(call => call.path === 'workflowPrompt.saveDraft').map(call => call.input)
const target = { kind: 'skill' as const, id: 'sk-verify-and-ship', nodeId: 'wp-dev' }
const pause = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

it('half-composed words are saved when the page goes away', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  edit()
  typeAt(3, '')
  fireEvent.compositionStart(editor())
  editor().querySelector('[data-i="3"] .pe-mark')!.append('測試')
  cleanup()
  await pause(0)
  expect(saved(calls)[0].text).toContain('修正所有錯誤。測試')
})
it('choices and edits are taken while the host is away, 優化 is not, and they are sent when it is back', async () => {
  let away = false
  const { calls, rerender } = setup({ reply: async (path, _input, next) => { if (away && path.startsWith('workflowPrompt.')) refuse(false); return next() } })
  await openSkill(/^驗證與交付/)
  away = true
  rerender(1, true, true)
  fireEvent.click(mark(5))
  fireEvent.click(within(note()!).getByRole('button', { name: '留著' }))
  // The pane sends after its pending drafts are flushed, a microtask later: let that first try meet the host while it is away.
  await waitFor(() => expect(calls.some(call => call.path === 'workflowPrompt.decide')).toBe(true))
  edit()
  typeAt(3, '離線寫的')
  edit()
  expect(plan()).toBe('2 項照你的決定，4 項自動')
  expect(cta()).toHaveAttribute('aria-disabled', 'true')
  away = false
  rerender(2, false, false)
  await waitFor(() => expect(saved(calls).length).toBeGreaterThan(0), { timeout: 4000 })
  await waitFor(() => expect(calls.filter(call => call.path === 'workflowPrompt.decide').length).toBeGreaterThan(1))
  expect(new Set(calls.filter(call => call.path === 'workflowPrompt.decide').map(call => call.input.requestId)).size).toBe(1)
  expect(plan()).toBe('2 項照你的決定，4 項自動')
})
/** The host's text without the sentence the card is about, until it is put back. */
function withoutSentence() {
  const gone = { on: false }
  const calls = setup({ reply: async (path, _input, next) => {
    const result = await next() as any
    if (path === 'workflowPrompt.view' && gone.on && result.target.id === target.id) Object.assign(result, { rev: result.rev + 1, text: 'Only one.', sentences: [{ start: 0, end: 9 }], issues: [], translation: null, decisions: [] })
    return result
  } })
  return { ...calls, gone }
}
const lost = () => pane().querySelector<HTMLElement>('.wfp-note[data-lost]')
it('a card whose sentence went stays with what was typed, says so, and sends it to the whole prompt with the quote', async () => {
  const { calls, rerender, gone } = withoutSentence()
  await openSkill(/^驗證與交付/)
  fireEvent.click(mark(3))
  fireEvent.change(within(note()!).getByRole('textbox', { name: /這一句要怎麼調整/ }), { target: { value: '只看改到的' } })
  gone.on = true
  rerender(2)
  await waitFor(() => expect(lost()).toHaveTextContent('這一句已經改了'))
  expect(lost()!.querySelector('.wfp-reason span')!.textContent).toContain('type')
  fireEvent.change(within(lost()!).getByRole('textbox'), { target: { value: '只看改到的檔案' } })
  fireEvent.click(within(lost()!).getByRole('button', { name: '交給整份' }))
  await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.decide')!.input).toMatchObject({ span: null, choice: { instruction: expect.stringMatching(/^「.+」：只看改到的檔案$/) } }))
  expect(lost()).toBeNull()
})
it.each([['whole', 'ask', false], ['span', 'edit', false], ['sentence', 'ask', true]] as const)('resumes the selected half-written %s/%s field left by another window (phone %s)', async (kind, part, phone) => {
  const width = phone ? vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390) : null
  let current: any
  const { rerender } = setup({ reply: async (path, _input, next) => {
    const result = await next() as any
    if (path === 'workflowPrompt.view' && result.target.id === target.id) current = result
    return result
  } })
  if (phone) { fireEvent.click(await emblem('開發')); fireEvent.click(await screen.findByRole('button', { name: /^驗證與交付/ })); await waitFor(() => expect(current).toBeTruthy()) }
  else await openSkill(/^驗證與交付/)
  const sentence = current.sentences[3]
  const quote = kind === 'whole' ? '' : current.text.slice(sentence.start, sentence.end)
  const place = kind === 'whole' ? { kind } : kind === 'sentence' ? { kind, sentence: 3, issue: null } : { kind, span: { from: { sentence: 3, offset: 0 }, to: { sentence: 3, offset: quote.length }, quote, locale: null } }
  for (const [index, value] of ['Older unfinished instruction', 'Newer unfinished instruction'].entries()) {
    const key = `atelier.workflow-prompt.unsent.v2/preview/${encodeURIComponent('skill:sk-verify-and-ship:wp-dev')}/closed-${index}/field/half-${index}`
    localStorage.setItem(key, JSON.stringify({ place, part, value, quote, rev: current.rev, at: index + 1 }))
  }
  rerender(2)
  const older = await screen.findByText('Older unfinished instruction', { selector: '.wfp-leftover p' })
  fireEvent.click(within(older.closest<HTMLElement>('.wfp-leftover')!).getByRole('button', { name: '繼續寫' }))
  await waitFor(() => expect(within(stage()).getAllByRole('textbox').some(node => (node as HTMLTextAreaElement).value === 'Older unfinished instruction')).toBe(true))
  // Resuming one field must not overwrite or consume what the other window wrote.
  expect(screen.getByText('Newer unfinished instruction', { selector: '.wfp-leftover p' })).toBeInTheDocument()
  expect([...Array(localStorage.length)].map((_, index) => localStorage.getItem(localStorage.key(index)!)).some(value => value?.includes('Newer unfinished instruction'))).toBe(true)
  width?.mockRestore()
})
it('a running 優化 leaves the text to read, locks only editing and can be called off', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  fireEvent.click(cta())
  expect(pane().querySelector('.wfp-edit')).toHaveAttribute('aria-disabled', 'true')
  edit()
  expect(editor()).toBeNull()
  expect(pane().querySelector('.wfp-prompt')).not.toHaveAttribute('data-locked')
  fireEvent.click(within(pane().querySelector<HTMLElement>('.wfp-plan')!).getByRole('button', { name: '取消' }))
  await waitFor(() => expect(cta()).toHaveTextContent('優化'))
  await waitFor(() => expect(calls.some(call => call.path === 'workflowPrompt.dismissProposal')).toBe(true))
})
it('a change that was applied can be taken back until the next one', async () => {
  const { calls } = setup()
  await openSkill(/^驗證與交付/)
  fireEvent.click(cta())
  await waitFor(() => expect(cta()).toHaveTextContent('套用'), { timeout: 4000 })
  fireEvent.click(cta())
  await waitFor(() => expect(cta()).toHaveTextContent('已套用'))
  expect(within(pane()).queryByRole('button', { name: '還原' })).toBeNull()
  fireEvent.click(await within(pane()).findByRole('button', { name: '還原' }, { timeout: 5000 }))
  await waitFor(() => expect(calls.find(call => call.path === 'workflowPrompt.undo')!.input).toMatchObject({ rev: expect.any(Number) }))
  await waitFor(() => expect(pane().querySelector('.wfp-total b')!.textContent).toBe('69'))
}, 15_000)

// ─── Keyboard, focus, small pages ────────────────────────────────────────────

it('a sheet on a narrow page leaves nothing behind it to reach, and gives the focus back', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390)
  setup()
  fireEvent.click(await emblem('開發'))
  fireEvent.click(await screen.findByRole('button', { name: /^驗證與交付/ }))
  await waitFor(() => expect(document.querySelector('.wfp-phone-article [data-i="3"] .pe-mark')).not.toBeNull())
  const words = document.querySelector<HTMLElement>('.wfp-phone-article [data-i="3"] .pe-mark')!
  act(() => words.focus())
  fireEvent.click(words)
  expect(document.querySelector('.wfp-sheet')).toHaveFocus()
  expect(document.querySelector('.wfp-phone-skill')!.closest('[inert]')).not.toBeNull()
  reducedMotion.on = true
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(document.querySelector('.wfp-sheet')).toBeNull())
  expect(words).toHaveFocus()
  width.mockRestore()
})

it.each(['desktop', 'phone', 'pinned-source'] as const)('selects, searches and unbinds skills on %s, restoring focus on Escape', async layout => {
  const width = layout === 'phone' ? vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390) : null
  try {
    const { calls } = setup({ reply: async (path, _input, next) => {
      const result = await next() as any
      if (path === 'skill.list' && layout === 'pinned-source') for (const skill of result) skill.editable = false
      return result
    } })
    fireEvent.click(await emblem('開發'))
    const opener = screen.getByRole('button', { name: '選技能' })
    fireEvent.click(opener)
    const panel = await screen.findByRole('dialog', { name: '技能' })
    const search = within(panel).getByRole('textbox', { name: '搜尋技能' })
    fireEvent.change(search, { target: { value: 'investigate' } })
    await waitFor(() => expect(panel.querySelectorAll('li')).toHaveLength(1))
    fireEvent.click(within(panel).getByRole('button', { name: '必用' }))
    expect(within(panel).getByRole('button', { name: '必用' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(calls.some(call => call.path === 'skill.bind')).toBe(true))
    fireEvent.click(within(panel).getByRole('button', { name: '不用' }))
    await waitFor(() => expect(calls.some(call => call.path === 'skill.unbind')).toBe(true))
    expect(calls.filter(call => call.path === 'skill.bind')[0].input).toMatchObject({ nodeId: 'wp-dev', mode: 'required', expectedMode: null })
    expect(calls.filter(call => call.path === 'skill.unbind')[0].input).toMatchObject({ expectedMode: 'required' })
    reducedMotion.on = true
    fireEvent.keyDown(panel, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '技能' })).toBeNull())
    expect(opener).toHaveFocus()
  } finally { width?.mockRestore() }
})

it.each(['phone-open', 'desktop-graph'] as const)('rolls back a rejected binding, keeps the newest queued choice and explains the failure (%s)', async layout => {
  const width = layout.startsWith('phone') ? vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390) : null
  try {
    let release: (() => void) | undefined, failed = false
    const { calls } = setup({ reply: async (path, _input, next) => {
      if (path === 'workflow.nodeUpdate') throw new Error('model write refused')
      if (path === 'skill.bind' && !failed) { failed = true; await new Promise<void>(resolve => { release = resolve }); throw new Error('另一個視窗已更改') }
      return next()
    } })
    fireEvent.click(await emblem('開發'))
    fireEvent.click(screen.getByRole('button', { name: '選技能' }))
    let panel = await screen.findByRole('dialog', { name: '技能' })
    fireEvent.change(within(panel).getByRole('textbox', { name: '搜尋技能' }), { target: { value: 'investigate' } })
    let required = await within(panel).findByRole('button', { name: '必用' })
    fireEvent.click(required)
    expect(required).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(release).toBeTruthy())
    if (!layout.endsWith('open')) {
      reducedMotion.on = true
      fireEvent.keyDown(panel, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '技能' })).toBeNull())
    }
    if (layout.endsWith('graph')) {
      fireEvent.click(screen.getByRole('button', { name: '返回' }))
    }
    act(() => release!())
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('另一個視窗已更改'))
    if (layout.endsWith('graph')) fireEvent.click(await emblem('開發'))
    if (layout.endsWith('model')) {
      fireEvent.click(screen.getByRole('button', { name: '模型' }))
      fireEvent.click(document.querySelectorAll('.ui-segments[data-layout="tiles"] button')[1])
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('存不進去'))
      expect(screen.getByRole('alert')).toHaveTextContent('另一個視窗已更改')
      fireEvent.click(screen.getByRole('button', { name: '技能' }))
    }
    if (!layout.endsWith('open')) {
      fireEvent.click(screen.getByRole('button', { name: '選技能' }))
      panel = await screen.findByRole('dialog', { name: '技能' })
      fireEvent.change(within(panel).getByRole('textbox', { name: '搜尋技能' }), { target: { value: 'investigate' } })
      required = await within(panel).findByRole('button', { name: '必用' })
    }
    await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent('另一個視窗已更改'))
    within(panel).getByRole('alert').focus()
    fireEvent.keyDown(within(panel).getByRole('alert'), { key: 'Tab' })
    expect(within(panel).getByRole('textbox', { name: '搜尋技能' })).toHaveFocus()
    expect(within(panel).getByRole('button', { name: '不用' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(panel).getByRole('button', { name: '可用' }))
    fireEvent.click(required)
    await waitFor(() => expect(calls.filter(call => call.path === 'skill.bind')).toHaveLength(3))
    expect(calls.filter(call => call.path === 'skill.bind').map(call => call.input.expectedMode)).toEqual([null, null, 'available'])
    expect(required).toHaveAttribute('aria-pressed', 'true')
    expect(within(panel).queryByRole('alert')).toBeNull()
  } finally { width?.mockRestore() }
})

it('allows phone prompt and skill edits without granting executable workflow editing', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390)
  try {
    setup({ canEdit: false, canEditPrompts: true })
    const dev = await emblem('開發')
    fireEvent.click(screen.getByRole('button', { name: '提示詞' }))
    expect(await screen.findByRole('textbox', { name: '告訴 agent 整份要怎麼調整' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '步驟圖' }))
    act(() => dev.focus())
    fireEvent.click(dev)
    expect(screen.getByRole('button', { name: '返回' })).toHaveFocus()
    expect(screen.getByRole('button', { name: '選技能' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    expect([...document.querySelectorAll('.ui-segments[data-layout="tiles"] button')].every(button => button.getAttribute('aria-disabled') === 'true')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(dev).toHaveFocus()
    expect(stage().dataset.view).toBe('graph')
  } finally { width.mockRestore() }
})

it('offers the first skill, retries a failed list and blocks writes while offline', async () => {
  let fail = true
  const { calls, rerender } = setup({ reply: async (path, _input, next) => {
    if (path === 'skill.list' && fail) { fail = false; throw new Error('connection lost') }
    const result = await next() as any
    if (path === 'workflowPrompt.overview') result.steps.find((step: any) => step.nodeId === 'wp-dev').skills = []
    return result
  } })
  fireEvent.click(await emblem('開發'))
  const opener = screen.getByRole('button', { name: '選技能' })
  act(() => opener.focus())
  fireEvent.click(opener)
  const panel = await screen.findByRole('dialog', { name: '技能' })
  expect(await within(panel).findByRole('alert')).toHaveTextContent('connection lost')
  fireEvent.click(within(panel).getByRole('button', { name: '重試' }))
  fireEvent.change(within(panel).getByRole('textbox', { name: '搜尋技能' }), { target: { value: 'investigate' } })
  const required = await within(panel).findByRole('button', { name: '必用' })
  expect(required).toBeEnabled()
  rerender(2, false, true)
  expect(required).toBeDisabled()
  fireEvent.click(required)
  expect(calls.some(call => call.path === 'skill.bind')).toBe(false)
  reducedMotion.on = true
  fireEvent.keyDown(panel, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '技能' })).toBeNull())
  expect(stage().querySelector('.ui-back')).toHaveFocus()
})


/** A host with instruction sources: two connections, one project with two auto-loaded files. */
function sourcesHost() {
  const state = {
    providers: [{ vendor: 'codex', text: 'Codex 全域', rev: 2, savedAt: 1 }, { vendor: 'claude', text: '', rev: 0, savedAt: null }],
    connections: [
      { accountId: 'codex2', vendor: 'codex', name: 'Codex-Main', status: 'active', override: false, text: '', rev: 0, savedAt: null, nativeGlobal: { path: '~/.codex-atelier-2/AGENTS.md', exists: true, controllable: true } },
      { accountId: 'claude', vendor: 'claude', name: 'Claude', status: 'active', override: false, text: '', rev: 0, savedAt: null, nativeGlobal: { path: '~/.claude/CLAUDE.md', exists: true, controllable: true } }
    ],
    nativeGlobals: [{ vendor: 'codex', enabled: true }, { vendor: 'claude', enabled: true }],
    projects: [{ id: 'p1', name: 'Example', hasCheckout: true }],
    excluded: [] as string[],
    stale: false
  }
  const files = () => ({ projectId: 'p1', name: 'Example', checkout: '~/example', storedInstructions: '只改 example', missingExclusions: [],
    files: [{ path: 'AGENTS.md', loaders: ['codex', 'atelier'], scope: '', modified: false }, { path: 'web/CLAUDE.md', loaders: ['claude'], scope: 'web', modified: true }].map(file => ({ ...file, excluded: state.excluded.includes(file.path) })) })
  const conflict = () => new CallError('stale', true, 'conflict')
  const answer: Record<string, (input: any) => unknown> = {
    'instructionSources.overview': () => structuredClone({ providers: state.providers, connections: state.connections, nativeGlobals: state.nativeGlobals, projects: state.projects }),
    'instructionSources.revisions': () => [{ rev: 2, text: 'Codex 全域', savedAt: 2 }, { rev: 1, text: '第一版', savedAt: 1 }],
    'instructionSources.projectFiles': () => files(),
    'instructionSources.preview': input => ({ ...input, sources: [
      { kind: 'provider_text', vendor: input.vendor, accountId: null, name: null, path: null, status: 'active', reason: null, rev: 2, hash: 'abc' },
      { kind: 'native_global', vendor: input.vendor, accountId: null, name: null, path: '~/.codex-atelier-2/AGENTS.md', status: state.nativeGlobals[0].enabled ? 'active' : 'excluded', reason: state.nativeGlobals[0].enabled ? null : 'native_global_off', rev: null, hash: 'def' },
      { kind: 'project_file', vendor: null, accountId: null, name: null, path: 'web/CLAUDE.md', loaders: ['claude'], status: 'excluded', reason: 'other_vendor', rev: null, hash: 'ghi' }
    ] }),
    'instructionSources.runRecords': () => [{ launchId: 'launch-1', recordId: 'r1', entry: 'workflow', runtime: 'codex', requestedAccountId: 'codex1', requestedName: 'Codex-Old', accountId: 'codex2', accountName: 'Codex-Main', fallbackReason: 'over_cap', projectId: 'p1', projectName: 'Example', title: '實作', startedAt: 1, resumed: false, sources: [] }],
    'instructionSources.saveProviderText': input => {
      const row = state.providers.find(provider => provider.vendor === input.vendor)!
      if (state.stale || input.expectedRev !== row.rev) { state.stale = false; row.text = '別人的版本'; row.rev += 1; throw conflict() }
      row.text = input.text; row.rev += 1
    },
    'instructionSources.saveConnectionText': input => { Object.assign(state.connections.find(row => row.accountId === input.accountId)!, { override: input.override, text: input.text, rev: input.expectedRev + 1 }) },
    'instructionSources.setNativeGlobal': input => { state.nativeGlobals.find(row => row.vendor === input.vendor)!.enabled = input.enabled },
    'instructionSources.setProjectExclusions': input => { state.excluded = input.excluded }
  }
  return { state, reply: async (path: string, input: unknown, next: () => Promise<unknown>) => path in answer ? answer[path](input) : next() }
}
const sourcePage = () => document.querySelector<HTMLElement>('.wfs-sources[data-in]')!
const openSources = async (item: string) => {
  await emblem('開發')
  fireEvent.click(within(document.querySelector<HTMLElement>('.ui-rail[data-in]')!).getByRole('button', { name: '提示詞' }))
  fireEvent.click(within(screen.getByRole('navigation', { name: '指令來源' })).getByRole('button', { name: item }))
  await waitFor(() => expect(sourcePage().querySelector('.wfs-page')).not.toBeNull())
}

// Source prompts share the in-place contenteditable editor with the optimizer.
const typeSource = (value: string) => {
  const field = within(sourcePage()).getByRole('textbox')
  expect(field).toHaveAttribute('contenteditable', 'true')
  act(() => {
    field.focus()
    getSelection()!.selectAllChildren(field)
    field.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: value, bubbles: true, cancelable: true }))
    field.blur()
  })
}

it('keeps a provider text with revisions, and a stale save shows the newer text instead', async () => {
  const host = sourcesHost(), { calls } = setup({ reply: host.reply })
  await openSources('OpenAI / Codex')
  expect(within(sourcePage()).getByText('Codex 全域')).toBeTruthy()
  typeSource('Codex 新版')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '儲存' }))
  await waitFor(() => expect(within(sourcePage()).queryByRole('button', { name: '儲存' })).toBeNull())
  expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('Codex 新版')
  expect(calls.find(call => call.path === 'instructionSources.saveProviderText')!.input).toMatchObject({ vendor: 'codex', text: 'Codex 新版', expectedRev: 2 })
  host.state.stale = true
  typeSource('我的版本')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '儲存' }))
  expect(await within(sourcePage()).findByRole('alert')).toBeTruthy()
  await waitFor(() => expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('我的版本'))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '取消' }))
  expect(within(sourcePage()).getByText('別人的版本')).toBeTruthy()
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '修訂紀錄' }))
  fireEvent.click(await within(sourcePage()).findByRole('button', { name: /第一版/ }))
  expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('第一版')
  fireEvent.click(within(screen.getByRole('navigation', { name: '指令來源' })).getByRole('button', { name: 'Anthropic / Claude' }))
  await waitFor(() => expect(within(sourcePage()).getByRole('textbox')).not.toHaveTextContent('第一版'))
  expect(within(sourcePage()).getByRole('heading', { name: 'Anthropic 全域指令' })).toBeTruthy()
})

it('a connection override replaces its provider text and goes back to inheriting; native loading waits for 套用', async () => {
  const host = sourcesHost(), { calls } = setup({ reply: host.reply })
  await openSources('OpenAI / Codex')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '編輯連線覆寫' }))
  await waitFor(() => expect(sourcePage().querySelector('[data-page="override"]')).not.toBeNull())
  typeSource('只給 Main')
  fireEvent.click(within(sourcePage()).getByRole('switch', { name: '自動載入' }))
  expect(calls.some(call => call.path === 'instructionSources.setNativeGlobal')).toBe(false)
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '套用變更' }))
  await waitFor(() => expect(host.state.nativeGlobals[0].enabled).toBe(false))
  expect(host.state.connections[0]).toMatchObject({ override: true, text: '只給 Main' })
  await waitFor(() => expect(within(sourcePage()).getByRole('switch', { name: '自動載入' })).toHaveAttribute('aria-checked', 'false'))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '恢復沿用供應商指令' }))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '套用變更' }))
  await waitFor(() => expect(host.state.connections[0]).toMatchObject({ override: false, text: '只給 Main' }))
  expect(host.state.nativeGlobals[0].enabled).toBe(false)
})

it('ignores a project file only after 套用, and 取消 takes the choice back', async () => {
  const host = sourcesHost(), { calls } = setup({ reply: host.reply })
  await openSources('專案檔案')
  const file = await within(sourcePage()).findByRole('checkbox', { name: 'AGENTS.md' })
  expect(within(sourcePage()).getByText('只改 example')).toBeTruthy()
  fireEvent.click(file)
  expect(sourcePage().querySelector('.wfs-bar[data-in]')).not.toBeNull()
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '取消' }))
  expect(file).toBeChecked()
  fireEvent.click(file)
  fireEvent.click(within(sourcePage()).getByRole('checkbox', { name: 'web/CLAUDE.md' }))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '套用變更' }))
  await waitFor(() => expect(host.state.excluded).toEqual(['AGENTS.md', 'web/CLAUDE.md']))
  expect(calls.filter(call => call.path === 'instructionSources.setProjectExclusions')).toHaveLength(1)
  await waitFor(() => expect(sourcePage().querySelector('.wfs-bar[data-in]')).toBeNull())
  expect(within(sourcePage()).getByRole('checkbox', { name: 'AGENTS.md' })).not.toBeChecked()
})

it('previews the sources a run would get for the chosen entry, and shows what a past run got', async () => {
  const host = sourcesHost(), { calls } = setup({ reply: host.reply })
  await openSources('生效來源')
  await waitFor(() => expect(sourcePage().querySelectorAll('.wfs-source-rows tr')).toHaveLength(3))
  expect(sourcePage().querySelector('.wfs-source-rows tr[data-off]')).toHaveTextContent('不適用：Claude 專用')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '聊天' }))
  await waitFor(() => expect(calls.filter(call => call.path === 'instructionSources.preview').at(-1)!.input).toMatchObject({ vendor: 'codex', accountId: 'codex2', entry: 'chat' }))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: /實作/ }))
  const record = sourcePage().querySelector('.wfs-fields')!
  expect(record).toHaveTextContent('Codex-Old')
  expect(record).toHaveTextContent('Codex-Main')
  expect(record).toHaveTextContent('額度不足')
})

it('a reader who cannot edit prompts reads the sources and changes nothing', async () => {
  const host = sourcesHost()
  setup({ reply: host.reply, canEditPrompts: false })
  await openSources('OpenAI / Codex')
  expect(within(sourcePage()).getByRole('textbox')).toHaveAttribute('contenteditable', 'false')
  expect(within(sourcePage()).getByRole('switch', { name: '自動載入' })).toBeDisabled()
  expect(within(sourcePage()).getByRole('button', { name: /這個連線的內容/ })).toBeDisabled()
})

it('a narrow page reaches the sources from the prompt and goes back one page at a time', async () => {
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390)
  const host = sourcesHost()
  setup({ reply: host.reply })
  await emblem('開發')
  fireEvent.click(within(document.querySelector<HTMLElement>('.wfp-graph-tabs')!).getByRole('button', { name: '提示詞' }))
  fireEvent.click(screen.getByRole('button', { name: '指令來源' }))
  await waitFor(() => expect(document.querySelector('.wfp-phone[data-view="sources"] .wfs-sources[data-in] .wfs-page')).not.toBeNull())
  fireEvent.click(within(screen.getByRole('navigation', { name: '指令來源' })).getByRole('button', { name: '專案檔案' }))
  expect(await screen.findByRole('checkbox', { name: 'AGENTS.md' })).toBeTruthy()
  fireEvent.click(within(document.querySelector<HTMLElement>('.wfp-phone[data-view="sources"]')!).getByRole('button', { name: '返回' }))
  await waitFor(() => expect(document.querySelector('.wfp-phone[data-view="sources"]')).toBeNull())
  expect(screen.getByRole('button', { name: '指令來源' })).toBeTruthy()
  width.mockRestore()
})

it('keeps the newest entry preview when an older request finishes last', async () => {
  const host = sourcesHost()
  let release: (() => void) | undefined
  setup({ reply: async (path, input: any, next) => {
    if (path !== 'instructionSources.preview') return host.reply(path, input, next)
    if (input.entry === 'workflow') await new Promise<void>(resolve => { release = resolve })
    return { ...input, sources: [{ kind: 'project_file', path: `${input.entry}-only.md`, status: 'active', reason: null }] }
  } })
  await openSources('生效來源')
  await waitFor(() => expect(release).toBeTypeOf('function'))
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '聊天' }))
  expect(await within(sourcePage()).findByText('chat-only.md')).toBeTruthy()
  await act(async () => release!())
  expect(within(sourcePage()).queryByText('workflow-only.md')).toBeNull()
  expect(within(sourcePage()).getByText('chat-only.md')).toBeTruthy()
})

it('a completed save on the old provider cannot discard the new provider draft', async () => {
  const host = sourcesHost()
  let release: (() => void) | undefined
  setup({ reply: async (path, input, next) => {
    if (path === 'instructionSources.saveProviderText') await new Promise<void>(resolve => { release = resolve })
    return host.reply(path, input, next)
  } })
  await openSources('OpenAI / Codex')
  typeSource('Codex saved')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '儲存' }))
  fireEvent.click(within(screen.getByRole('navigation', { name: '指令來源' })).getByRole('button', { name: 'Anthropic / Claude' }))
  typeSource('Claude draft')
  await act(async () => release!())
  expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('Claude draft')
  expect(host.state.providers[0].text).toBe('Codex saved')
  expect(host.state.providers[1].text).toBe('')
})

it.each(['project', 'override'] as const)('retains unsaved %s changes after a refused write', async kind => {
  const host = sourcesHost()
  let fail = true
  setup({ reply: async (path, input, next) => {
    if (fail && path === (kind === 'project' ? 'instructionSources.setProjectExclusions' : 'instructionSources.setNativeGlobal')) throw new CallError('unavailable', true, 'internal')
    return host.reply(path, input, next)
  } })
  await openSources(kind === 'project' ? '專案檔案' : '連線覆寫')
  if (kind === 'project') fireEvent.click(await within(sourcePage()).findByRole('checkbox', { name: 'AGENTS.md' }))
  else {
    typeSource('saved override')
    fireEvent.click(within(sourcePage()).getByRole('switch'))
  }
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '套用變更' }))
  expect(await within(sourcePage()).findByRole('alert')).toBeTruthy()
  await waitFor(() => expect(within(sourcePage()).getByRole('button', { name: '套用變更' })).not.toBeDisabled())
  if (kind === 'project') expect(within(sourcePage()).getByRole('checkbox', { name: 'AGENTS.md' })).not.toBeChecked()
  else {
    expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('saved override')
    expect(within(sourcePage()).getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  }
  fail = false
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '套用變更' }))
  await waitFor(() => expect(kind === 'project' ? host.state.excluded : host.state.nativeGlobals[0].enabled).toEqual(kind === 'project' ? ['AGENTS.md'] : false))
})


it('refreshes confirmed source fields without discarding unsaved choices or silently rebasing text', async () => {
  const host = sourcesHost(), page = setup({ reply: host.reply })
  await openSources('專案檔案')
  fireEvent.click(await within(sourcePage()).findByRole('checkbox', { name: 'AGENTS.md' }))
  host.state.excluded = ['web/CLAUDE.md']
  page.rerender(2)
  await waitFor(() => expect(within(sourcePage()).getByRole('checkbox', { name: 'web/CLAUDE.md' })).not.toBeChecked())
  expect(within(sourcePage()).getByRole('checkbox', { name: 'AGENTS.md' })).not.toBeChecked()
  fireEvent.click(within(screen.getByRole('navigation', { name: '指令來源' })).getByRole('button', { name: 'OpenAI / Codex' }))
  typeSource('保留我的草稿')
  host.state.providers[0].text = '外部新版'
  host.state.providers[0].rev += 1
  page.rerender(3)
  await waitFor(() => expect(page.calls.filter(row => row.path === 'instructionSources.overview').length).toBeGreaterThan(2))
  expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('保留我的草稿')
  fireEvent.click(within(sourcePage()).getByRole('button', { name: '儲存' }))
  expect(await within(sourcePage()).findByRole('alert')).toBeTruthy()
  expect(page.calls.find(row => row.path === 'instructionSources.saveProviderText')!.input.expectedRev).toBe(2)
  expect(within(sourcePage()).getByRole('textbox')).toHaveTextContent('保留我的草稿')
})

it('keeps confirmed workflow content when returning before the host responds', async () => {
  let pending = false
  const { again } = setup({ reply: (_path, _input, next) => pending ? new Promise(() => {}) : next() })
  await emblem('開發')
  cleanup()
  pending = true
  again()
  expect(screen.getByRole('button', { name: '開發' })).toBeVisible()
})
