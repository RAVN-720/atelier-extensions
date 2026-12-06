// A press in the decision card (useCanvasDecision) against the real decision handlers, through /mobile/call.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { initDb, getDb } from '@atelier-host/src/main/db/index'
import { dispatch } from '@atelier-host/src/main/handlers'
import { executeMobileCall } from '@atelier-host/src/daemon/mobile-call'
import { published } from '@atelier-host/src/main/test-support/canvas-fixture'
import { pageAnchor } from '../client/canvas/canvas-model'
import { canvasStore, resetCanvasStoresForTests } from '../client/canvas/canvas-store'
import { useCanvasDecision, type DecisionAnswer } from '../client/screens/canvas/useCanvasDecision'
import { CallError, type WorkspaceClient } from '../client/transport'
import type { DecisionOption } from '../shared/stage-decision'

vi.mock('@atelier-host/src/main/task-complexity-queue', () => ({ taskComplexityPending: () => false, settleTaskComplexity: vi.fn(), recoverTaskComplexities: () => {}, recordTaskTitlePresentation: () => {} }))
vi.mock('@atelier-host/src/main/task-chat', async original => ({ ...await original<typeof import('@atelier-host/src/main/task-chat')>(), syncTaskChat: vi.fn() }))
vi.mock('../client/canvas/canvas-crop', () => ({ uploadCrop: vi.fn(async () => null) }))
const directory = mkdtempSync(join(tmpdir(), 'atelier-canvas-decision-'))
beforeAll(() => { vi.stubEnv('ATELIER_DATA', directory); initDb() })
afterEach(() => { cleanup(); resetCanvasStoresForTests(); cut.clear(); calls.length = 0 })
afterAll(() => { vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })

const cut = new Set<string>(), calls: string[] = []
async function call<T = unknown>(path: string, input: unknown): Promise<T> {
  calls.push(path)
  if (cut.has(path)) throw new CallError('連線逾時，稍後會重新連線。', false)
  const reply = await executeMobileCall({ path, input: JSON.parse(JSON.stringify(input)), requestId: crypto.randomUUID() }, true, { dispatch, scheduleTaskComplexity: () => {} } as never)
    .catch(error => { throw new CallError((error as Error).message, true, (error as { code?: string }).code) }) as { ok: boolean; result?: T; error?: string; code?: string }
  if (reply.ok === false) throw new CallError(reply.error ?? '', true, reply.code)
  return (reply.result ?? reply) as T
}
const OPTIONS = [{ condition: 'approve', label: '核准', tone: 'primary' }, { condition: 'changes', label: '要改', tone: 'neutral' }] as unknown as DecisionOption[]
let windows = 0
async function screen() {
  const seeded = await published([{ title: 'A', after: { text: 'a' } }])
  const client = { connection: { url: `test://window-${++windows}` }, call, watch: async () => {} } as unknown as WorkspaceClient
  const store = canvasStore(client, seeded.taskId)
  store.show()
  const complete = async (option: DecisionOption, look?: object) => call<DecisionAnswer>('task.completeStage', { taskId: seeded.taskId, visitId: seeded.visitId, condition: option.condition, feedback: '', ...look })
  const notes = { comments: [], current: () => [], clear: () => {}, remove: () => {} }
  const view = renderHook(() => useCanvasDecision({ client, taskId: seeded.taskId, visitId: seeded.visitId, enabled: true, options: OPTIONS, labelOf: option => option.label, refused: () => false,
    locked: false, lockedLook: false, feedback: '', addFeedback: () => {}, notes: notes as never, report: null, importing: true, complete }))
  const press = async (condition: string) => { await act(async () => { view.result.current.choose(OPTIONS.find(option => option.condition === condition)!); await Promise.resolve() }); await waitFor(() => expect(store.get().press.busy).toBe(false)) }
  const send = async (condition: string, listed: string[]) => { await act(async () => { store.get().decision!.send(condition, new Set(listed)); await Promise.resolve() }); await waitFor(() => expect(store.get().press.busy).toBe(false)) }
  const item = (body: string) => call('canvas.comment', { id: body, messageId: `${body}m`, itemId: `${body}i`, canvasId: seeded.canvasId, anchor: pageAnchor(seeded.doc.pages[0].id), anchorRev: 1, body, cropPath: null })
  const stored = () => ({ visit: (getDb().$client.prepare('SELECT status FROM task_node_visits WHERE id = ?').get(seeded.visitId) as { status: string }).status,
    items: (getDb().$client.prepare('SELECT id, state FROM canvas_items WHERE canvas_id = ? ORDER BY created_at, rowid').all(seeded.canvasId) as Array<{ id: string; state: string }>).map(row => `${row.id} ${row.state}`) })
  return { ...seeded, store, view, press, send, item, stored, read: () => act(async () => { await store.reread() }) }
}

// Since 1.5.0 no send sheet asks first: a refused press says why where it was made, and the next press carries what was read.
it('an item that came between what was shown and the press refuses it, approving or not; read, the next press carries it', async () => {
  for (const condition of ['approve', 'changes']) {
    const s = await screen(), late = `late-${condition}`; await s.read()
    await s.item(late); calls.length = 0
    await s.press(condition)
    // Nothing is read before it.
    expect(calls[0]).toBe('task.completeStage')
    expect(s.stored()).toEqual({ visit: 'active', items: [`${late}i open`] })
    expect(s.store.get()).toMatchObject({ sheet: null, press: { error: '有新的意見，請看過再送出。' } })
    await s.read()
    await waitFor(() => expect(s.store.openIds(s.visitId)).toEqual([`${late}i`]))
    // Sending back would start the next stage here.
    if (condition === 'approve') {
      await s.press(condition)
      expect(s.stored()).toEqual({ visit: 'done', items: [`${late}i sent`] })
    }
    cleanup()
  }
})

it('never read: the daemon refuses and the item stays open; once the canvas reads, the press carries it', async () => {
  const s = await screen(); await s.item('kept'); cut.add('canvas.list')
  await s.press('approve')
  expect(s.stored()).toEqual({ visit: 'active', items: ['kepti open'] })
  await waitFor(() => expect(s.store.unreadable(s.visitId)).toEqual({ reason: '連線逾時' }))
  // The refusal names the canvas; its tab on screen marks every page shown, as CanvasBoard does.
  cut.clear(); await s.read()
  act(() => { for (const page of s.doc.pages) s.store.markShown(s.canvasId, 1, page.id) })
  await s.press('approve')
  await waitFor(() => expect(s.stored()).toEqual({ visit: 'done', items: ['kepti sent'] }))
})
