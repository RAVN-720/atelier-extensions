import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { TaskDetail } from '@atelier-host/src/client/screens/WorkDetail'
import { mergeTestReport } from '@atelier-host/src/shared/fixtures/merge-test-report'
import type { Task } from '../../../shared/types'
import type { CanvasDetail, CanvasSummary } from '../../../shared/contracts/canvas'
import { canvasStore, resetCanvasStoresForTests } from '../../canvas/canvas-store'
import { canvasHost, secondRound, thread } from '../../test-fixtures/review-canvas'
import type { WorkspaceClient, WorkspaceAction } from '../../transport'

// The task detail's strip and panels are the host's; the pages in them come from this package (docs/task-pages.md).
vi.mock('@atelier-host/src/client/screens/MobileWorkflowDetail', () => ({
  MobileWorkflowDetail: ({ aboveComposer, beforeComposer }: { aboveComposer?: ReactNode; beforeComposer?: ReactNode }) =>
    <section aria-label="完整流程">{aboveComposer}<form aria-label="輸入框">{beforeComposer}<textarea aria-label="補充要求"/></form></section>
}))
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetCanvasStoresForTests() })

const base = { id: 'task', title: '推播延遲', status: 'in_progress', priority: 'none', workflowId: 'wf' } as Task
const stage = (over: Record<string, unknown> = {}) => ({ visitId: 'v1', nodeId: 'n1', name: 'Dev', kind: 'stage', assigneeType: 'codex', state: 'running',
  goal: null, branchOptions: [], hasDefaultExit: true, escalation: null, retry: null, arrivedAt: 1, ...over })
const merge = mergeTestReport()
const action = vi.fn(async () => ({})) as unknown as WorkspaceAction
const tab = (name: RegExp | string) => screen.getByRole('tab', { name })
const selected = () => screen.getByRole('tab', { selected: true })

describe('task pages', () => {
  const summary = (id: string, key: string, title: string, kind: CanvasSummary['kind'], over: Partial<CanvasSummary> = {}): CanvasSummary => ({
    id, hostKind: 'task', hostId: 'task', key, title, kind, rev: 1, pageCount: 0, thumbs: [], decisionVisitId: null, updatedAt: 1, createdAt: 1,
    producer: { nodeId: 'n', name: '總結步驟' }, counts: { open: 0, sent: 0, done: 0, not_done: 0, verified: 0, reopened: 0, dropped: 0, unread: 0 }, ...over })
  const detailOf = (canvas: CanvasSummary, doc: Partial<CanvasDetail['doc']>, seen: Record<string, number> = {}, changedPages: string[] = []): CanvasDetail => ({
    canvas, doc: { pages: [], ...doc }, revisions: [], threads: [], seen, changedPages, revision: 'r1' })
  function pagesClient(read: () => unknown, details: CanvasDetail[]) {
    return { call: vi.fn(async (path: string, input?: { canvasId?: string }) => {
      if (path === 'task.workflowState') return read()
      if (path === 'workflow.get') return { id: 'wf', nodes: [], edges: [] }
      if (path === 'canvas.list') return { taskId: 'task', canvases: details.map(detail => detail.canvas), revision: 'r1' }
      if (path === 'canvas.get') return details.find(detail => detail.canvas.id === input?.canvasId)
      if (path === 'canvas.markSeen') return { ok: true }
      if (path === 'task.readOutputFile') return { path: '/out/notes.md', name: 'notes.md', size: 4, kind: 'markdown', content: '檔案內容' }
      return null
    }), connection: { url: 'mock://test' } } as unknown as WorkspaceClient
  }

  it('opens a closed task on its 總結 page, rendered as Markdown', async () => {
    const page = summary('s1', 'summary', '總結', 'doc', { createdAt: 3 })
    const client = pagesClient(() => ({ activeStages: [], records: [] }), [
      detailOf(summary('h1', 'score', '評分紀錄', 'html', { createdAt: 2 }), { html: '<p>x</p>' }), detailOf(page, { markdown: '### 做了什麼\n\n- 改用交付證據' })])
    render(<TaskDetail task={{ ...base, status: 'done' }} client={client} action={action} disabled={false} onAsk={() => {}}/>)
    await waitFor(() => expect(selected()).toHaveAccessibleName('總結'))
    expect(screen.getAllByRole('tab').map(item => item.textContent)).toEqual(['對話', '說明', '評分紀錄', '總結'])
    const panel = screen.getByRole('tabpanel')
    expect(await within(panel).findByRole('heading', { name: '做了什麼' })).toBeVisible()
    expect(within(panel).getByText('改用交付證據')).toBeVisible()
  })

  it('marks a page changed since it was opened with a dot after its name, and opening it marks it seen', async () => {
    const page = summary('h1', 'score', '評分紀錄', 'html', { rev: 2 })
    const client = pagesClient(() => ({ activeStages: [stage()], records: [] }), [detailOf(page, { html: '<p>x</p>' }, { body: 1 }, ['body'])])
    render(<TaskDetail task={base} client={client} action={action} disabled={false} onAsk={() => {}}/>)
    await waitFor(() => expect(tab('評分紀錄')).toHaveAccessibleDescription('有更新'))
    const dot = tab('評分紀錄').querySelector('.task-tab-dot')!
    expect(dot.previousElementSibling).toHaveTextContent('評分紀錄')
    expect(selected()).toHaveAccessibleName('對話')
    fireEvent.click(tab('評分紀錄'))
    await waitFor(() => expect(client.call).toHaveBeenCalledWith('canvas.markSeen', { canvasId: 'h1', pageId: 'body', rev: 2 }))
    await waitFor(() => expect(tab('評分紀錄').querySelector('.task-tab-dot')).toBeNull())
    expect(screen.getByRole('tabpanel').querySelector('iframe')).toHaveAttribute('sandbox', '')
  })

  it('opens a file of an extension page on that page, not in the hidden 說明', async () => {
    const page = summary('e1', 'ext-data', '擴充資料', 'ext:demo/table')
    const client = pagesClient(() => ({ activeStages: [stage()], records: [] }), [detailOf(page, { data: { file: '/out/notes.md' } })])
    render(<TaskDetail task={base} client={client} action={action} disabled={false} onAsk={() => {}}/>)
    fireEvent.click(await screen.findByRole('tab', { name: '擴充資料' }))
    fireEvent.click(await within(screen.getByRole('tabpanel')).findByRole('button', { name: 'notes.md' }))
    expect(await within(screen.getByRole('tabpanel')).findByText('檔案內容')).toBeVisible()
  })

  it('names new replies and the last round\'s waiting items on a canvas, with an attention dot on its tab, and failures on the test report\'s tab', async () => {
    const replied = thread(1, 'p-1', '標題用「建立」', 'done', { seenAt: 1 })
    replied.messages.push({ id: 'agent-1', threadId: replied.id, author: { kind: 'agent' }, body: '改好了', createdAt: 5, editedAt: null })
    const canvas = secondRound({ decisionVisitId: merge.stage.visitId, producer: { nodeId: 'uat', name: 'Agent UAT' }, threads: [replied, ...secondRound().threads.slice(1)] })
    const host = canvasHost([canvas], path => path === 'task.workflowState' ? { activeStages: [merge.stage], records: merge.records } : path === 'workflow.get' ? { id: 'wf', nodes: [], edges: [] } : null, merge.task.id)
    render(<TaskDetail task={{ ...base, ...merge.task } as Task} client={host.client} action={action} disabled={false} onAsk={() => {}}/>)
    await waitFor(() => expect(selected()).toHaveAccessibleName('測試結果 1 失敗'))
    await waitFor(() => expect(selected()).toHaveAccessibleDescription('1 則新回覆'))
    expect(selected().querySelector('.task-tab-dot')).toHaveAttribute('data-tone', 'attention')
    expect(await within(screen.getByRole('tabpanel')).findByText(/^1 則新回覆 · 3 頁 · 第 2 版 · 上一輪的意見 3 · Agent UAT/)).toBeVisible()
  })

  it('shows a doc page the send sheet asks for in its tab', async () => {
    const client = pagesClient(() => ({ activeStages: [stage()], records: [] }), [detailOf(summary('s1', 'summary', '總結', 'doc'), { markdown: '內文' })])
    render(<TaskDetail task={base} client={client} action={action} disabled={false} onAsk={() => {}}/>)
    await screen.findByRole('tab', { name: '總結' })
    act(() => canvasStore(client, 'task').openPage('s1'))
    await waitFor(() => expect(selected()).toHaveAccessibleName('總結'))
  })

})
