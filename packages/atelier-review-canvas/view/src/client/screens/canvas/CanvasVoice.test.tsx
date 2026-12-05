import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { Task } from '../../../shared/types'
import { mergeTestReport } from '@atelier-host/src/shared/fixtures/merge-test-report'
import { pageSlot, reopenSlot } from '../../canvas/canvas-model'
import type { MockCanvas } from '../../canvas/canvas-mock'
import { canvasStore, resetCanvasStoresForTests } from '../../canvas/canvas-store'
import { resetCanvasImagesForTests } from '../../canvas/canvas-images'
import { canvasHost, groupedDoc, reviewCanvas, reviewDoc, secondRound, thread } from '../../test-fixtures/review-canvas'
import type { WorkspaceAction } from '../../transport'
import { TaskDetail } from '@atelier-host/src/client/screens/WorkDetail'

/** Recording in one composer, the one with this label; its words come when the test says so. */
const voice = vi.hoisted(() => ({ phase: 'idle', label: '', deliver: (_: string) => {}, disabled: [] as boolean[], mounted: new Set<string>(), force: new Set<() => void>() }))
vi.mock('../NoteComposer', async () => {
  const { useEffect, useReducer } = await import('react')
  return { NoteComposer: (props: { label: string; value: string; disabled?: boolean; inactive?: boolean; onChange: (text: string) => void; onSubmit?: () => void; dictation?: () => (text: string) => void; onVoice?: (busy: boolean) => void }) => {
    const [, again] = useReducer((count: number) => count + 1, 0)
    useEffect(() => { voice.force.add(again); return () => { voice.force.delete(again) } }, [])
    const speaking = props.label === voice.label && voice.phase !== 'idle'
    useEffect(() => { if (speaking) { voice.mounted.add(props.label); const sink = props.dictation?.(); voice.deliver = text => sink?.(text); props.onVoice?.(true); return () => { voice.mounted.delete(props.label); props.onVoice?.(false) } } }, [speaking]) // eslint-disable-line react-hooks/exhaustive-deps
    if (props.label === '補充回饋') voice.disabled.push(!!props.disabled)
    return <textarea aria-label={props.label} data-speaking={speaking || undefined} disabled={props.disabled} value={props.value} onChange={event => props.onChange(event.target.value)}/>
  } }
})
vi.mock('../../canvas/canvas-crop', () => ({ uploadCrop: vi.fn(async () => null) }))
vi.mock('@atelier-host/src/client/screens/MobileWorkflowDetail', () => ({ MobileWorkflowDetail: ({ aboveComposer }: { aboveComposer?: ReactNode }) => <section>{aboveComposer}</section> }))
configure({ asyncUtilTimeout: 15000, defaultHidden: true })
let reduced = true, phone = false
beforeEach(() => {
  reduced = true; phone = false
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: (reduced && query.includes('reduce')) || (phone && query.includes('719px')), media: query, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => { cleanup(); Object.assign(voice, { phase: 'idle', label: '', disabled: [] }); resetCanvasStoresForTests(); resetCanvasImagesForTests(); vi.unstubAllGlobals() })

const merge = mergeTestReport({ structured: true }), taskId = merge.task.id, visit = merge.stage.visitId
const speak = (label: string, phase = 'transcribing') => act(() => { voice.label = label; voice.phase = phase; for (const again of voice.force) again() })
const spoken = (text?: string) => act(() => { if (text) voice.deliver(text); voice.phase = 'idle'; for (const again of voice.force) again() })
function setup(canvases: MockCanvas[] = [reviewCanvas()]) {
  for (const canvas of canvases) if (canvas.decisionVisitId === 'visit') canvas.decisionVisitId = visit
  const host = canvasHost(canvases, path => path === 'task.workflowState' ? { activeStages: [merge.stage], records: merge.records } : path === 'workflow.get' ? { id: 'wf', nodes: [], edges: [] } : null, taskId)
  const action = vi.fn(async (_: string, input: { visitId: string; canvasRevisions: Record<string, number>; canvasItems: string[] }) => host.mock.complete(input.visitId, input.canvasRevisions, input.canvasItems))
  const view = render(<TaskDetail task={merge.task as Task} client={host.client} action={action as unknown as WorkspaceAction} sampledAt={1} disabled={false} onAsk={() => {}}/>)
  return { ...host, action, view, store: canvasStore(host.client, taskId) }
}
/** A canvas is a page of the task: its tab, then 全螢幕. */
async function card(title = '測試結果') {
  const tab = await screen.findByRole('tab', { name: new RegExp(`^${title}`) })
  if (tab.getAttribute('aria-selected') !== 'true') fireEvent.click(tab)
  return within(document.getElementById(tab.getAttribute('aria-controls')!)!).findByRole('button', { name: '全螢幕' })
}
async function open(name?: string) {
  fireEvent.click(await card(name))
  const viewer = await screen.findByRole('dialog')
  await waitFor(() => expect(viewer.querySelector('[aria-busy="true"]')).toBeNull())
  return viewer
}
const key = (name: string, target: Element | Document | Window = document) => fireEvent.keyDown(target, { key: name })
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

describe('closing the viewer while a recording becomes words', () => {
  it('gives back the screen, the scroll, the focus and the keys at once, and the words still arrive', async () => {
    const host = setup(), from = await card(); from.focus()
    const viewer = await open()
    expect(document.body.style.overflow).toBe('hidden')
    speak('對這一頁留言')
    const layout = vi.fn(); document.addEventListener('atelier:image-preview-layout', layout)
    await act(async () => { fireEvent.click(within(viewer).getByRole('button', { name: /^返回任務/ })) })
    await settle()
    expect(document.querySelector('[data-overlay-interactive-rect]')).toBeNull()
    expect(layout).toHaveBeenCalled(); document.removeEventListener('atelier:image-preview-layout', layout)
    expect(viewer).not.toBeVisible()
    expect(document.body.style.overflow).toBe('')
    expect(from).toHaveFocus()
    // The keys are the card's again: a page key, Tab and a digit all pass.
    const seen: string[] = [], listen = (event: KeyboardEvent) => seen.push(event.key)
    window.addEventListener('keydown', listen); for (const name of ['ArrowRight', 'Tab', '9']) expect(key(name, document.body)).toBe(true)
    window.removeEventListener('keydown', listen)
    expect(seen).toEqual(['ArrowRight', 'Tab', '9'])
    const dock = screen.getByRole('textbox', { name: '補充回饋' }); dock.focus()
    expect(voice.mounted).toEqual(new Set(['對這一頁留言']))
    spoken('說的話'); await settle()
    expect(viewer).not.toBeInTheDocument()
    expect(dock).toHaveFocus()
    expect(host.store.unsent()).toMatchObject([{ text: '說的話', draft: { slot: pageSlot('p-1') } }])
  })

  it('the screen is given back during the way out too; its digits still reach nothing', async () => {
    reduced = false
    const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })]), viewer = await open()
    await waitFor(() => expect(host.store.get().decision).not.toBeNull())
    key('Escape')
    expect(viewer).toHaveAttribute('data-closing')
    expect(document.querySelector('[data-overlay-interactive-rect]')).toBeNull()
    expect(document.body.style.overflow).toBe('')
    expect(viewer.contains(document.activeElement)).toBe(false)
    key('1', document.body); await settle()
    expect(host.store.get().sheet).toBeNull()
  })

  it('opened again before the words are in, it is whole again, and returns the focus to what opened it', async () => {
    const host = setup(), viewer = await open(); speak('對這一頁留言')
    key('Escape'); await settle()
    // From somewhere else this time.
    const from = screen.getByRole('textbox', { name: '補充回饋' })
    act(() => canvasStore(host.client, taskId).openView({ canvasId: 'c1', pageId: null, mode: 'auto', from }))
    await waitFor(() => expect(viewer).toBeVisible())
    expect(viewer).toHaveAttribute('data-overlay-interactive-rect')
    expect(document.body.style.overflow).toBe('hidden')
    expect(viewer.contains(document.activeElement)).toBe(true)
    spoken(); key('Escape'); await waitFor(() => expect(viewer).not.toBeInTheDocument())
    expect(from).toHaveFocus()
  })

  it('ending a transcription moves no focus while the viewer stays open either', async () => {
    setup(); const viewer = await open(), next = within(viewer).getByRole('button', { name: /^下一頁/ })
    speak('對這一頁留言'); next.focus(); spoken('說的話'); await settle()
    expect(next).toHaveFocus()
  })
})

describe('a recording ends in the composer it was started in', () => {
  const gone = () => reviewCanvas({ docs: [reviewDoc(), { ...reviewDoc(2), pages: reviewDoc(2).pages.slice(0, 2) }], revisions: [{ rev: 1, visitId: visit, recordId: 'r1', createdAt: 1 }, { rev: 2, visitId: visit, recordId: 'r2', createdAt: 2 }], threads: [thread(1, 'p-3', '頁不在了')] })
  const still = (label: string) => expect(voice.mounted).toEqual(new Set([label]))

  it('turning to the pages that left waits for it; turning between pages does not', async () => {
    const host = setup([gone()]), viewer = await open()
    speak('對這一頁留言'); key('ArrowRight'); still('對這一頁留言')
    expect(viewer).toHaveAccessibleName('測試結果：修改貨架分組')
    key('ArrowRight'); still('對這一頁留言')
    expect(viewer).toHaveAccessibleName('測試結果：修改貨架分組')
    spoken('說的話')
    expect(host.store.unsent()).toMatchObject([{ text: '說的話', draft: { slot: pageSlot('p-1') } }])
    key('ArrowRight'); expect(viewer).toHaveAccessibleName('測試結果：已經拿掉的頁')
  })

  it('on a page of several things the words go to the one they were spoken for, whichever is being written by then', async () => {
    const host = setup([reviewCanvas({ docs: [groupedDoc()] })]), viewer = await open()
    const remark = (name: string) => fireEvent.click(within(viewer).getByRole('button', { name: `對「${name}」留言` }))
    remark('實機操作'); speak('對「實機操作」留言'); still('對「實機操作」留言')
    spoken('先說的')
    remark('數量正確'); fireEvent.change(within(viewer).getByRole('textbox'), { target: { value: '打的' } })
    expect(host.store.unsent().map(word => [word.text, word.draft?.slot])).toEqual([['先說的', pageSlot('a-1', 'p-5')], ['打的', pageSlot('a-1', 'p-4')]])
  })

  it('another canvas, from its tab, a key or a row of the sheet, waits for it', async () => {
    const c2 = reviewCanvas({ id: 'c2', title: '設計', decisionVisitId: null, threads: [{ ...thread(1, 'p-2', '補一張圖'), id: 'dt', items: [{ ...thread(1, 'p-2', '補一張圖').items[0], id: 'di', threadId: 'dt' }] }] })
    const host = setup([reviewCanvas(), c2]), viewer = await open()
    speak('對這一頁留言')
    fireEvent.click(within(viewer).getByRole('button', { name: /^設計/ })); key(']'); still('對這一頁留言')
    await waitFor(() => expect(host.store.get().decision).not.toBeNull())
    act(() => host.store.openSheet('return_to_review'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '退回審查' })).getByText('補一張圖')); await settle()
    still('對這一頁留言')
    expect(viewer).toHaveAccessibleName('測試結果：調整售價')
    spoken('說的話')
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveAccessibleName('設計：修改貨架分組'))
    expect(host.store.unsent()).toMatchObject([{ text: '說的話', canvasId: 'c1' }])
  })

  it('going to the round from the pages waits for it, on the phone too', async () => {
    for (const small of [false, true]) {
      phone = small
      setup([secondRound()]); const viewer = await open()
      const menu = (name: RegExp) => { if (small) fireEvent.click(within(viewer).getByRole('button', { name: /第 2 輪$/ })); fireEvent.click(within(viewer).getByRole(small ? 'menuitem' : 'button', { name })) }
      menu(/^全部 3 頁/)
      expect(viewer).toHaveAccessibleName('測試結果：調整售價')
      speak('對這一頁留言'); menu(/^上一輪的意見/); still('對這一頁留言')
      expect(viewer).toHaveAccessibleName('測試結果：調整售價')
      spoken(); menu(/^上一輪的意見/)
      expect(viewer).toHaveAccessibleName('測試結果：上一輪的意見')
      cleanup(); resetCanvasStoresForTests()
    }
  })

  it('in the round: its field stays through another item, 看這一頁 and the page list wait', async () => {
    const host = setup([secondRound()]), viewer = await open()
    expect(viewer).toHaveAccessibleName('測試結果：上一輪的意見')
    fireEvent.click(within(viewer).getByRole('button', { name: '還要改' }))
    speak('還要改：意見 1')
    fireEvent.change(within(viewer).getByRole('textbox', { name: '還要改：意見 1' }), { target: { value: '' } })
    fireEvent.click(within(viewer).getByRole('button', { name: '取消' })); still('還要改：意見 1')
    fireEvent.click(within(viewer).getByRole('button', { name: '看這一頁' })); still('還要改：意見 1')
    fireEvent.click(within(viewer).getByRole('button', { name: /^全部 3 頁/ })); still('還要改：意見 1')
    expect(viewer).toHaveAccessibleName('測試結果：上一輪的意見')
    spoken('還是不對')
    expect(host.store.draft('c1', reopenSlot('i1'))?.text).toBe('還是不對')
  })
})

it('the card’s own recording survives a press that only opens the sheet, or fails', async () => {
  const host = setup([reviewCanvas({ threads: [thread(1, 'p-1', '太擠')] })])
  await waitFor(() => expect(host.store.get().details.c1).toBeTruthy())
  const option = await screen.findByRole('button', { name: /^退回審查 · / }); await waitFor(() => expect(option).not.toHaveAttribute('aria-disabled'))
  speak('補充回饋', 'recording'); voice.disabled = []
  await act(async () => { fireEvent.click(option) })
  const sheet = within(await screen.findByRole('dialog', { name: '退回審查' }))
  host.action.mockRejectedValue(new Error('連線逾時'))
  await act(async () => { fireEvent.click(sheet.getByRole('button', { name: '退回審查' })) })
  expect(await sheet.findByText('連線逾時')).toBeInTheDocument()
  expect(voice.disabled).not.toContain(true)
  expect(voice.mounted).toEqual(new Set(['補充回饋']))
})
