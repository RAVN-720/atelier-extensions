import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AsanaSyncSettings } from './AsanaSyncSettings'
import type { ExternalViewBridge as ViewBridge } from '../../../view-ui/bridge'
import type { Account, Options, Preview, Rule, SyncView } from './contracts'
import { SCOPES } from '../oauth.mjs'
import { migrateLegacy } from '../store.mjs'

afterEach(cleanup)

type Handler = (input: any, requestId?: string) => unknown
const account: Account = { id: 'acct-1', kind: 'oauth', name: 'Alex', email: 'alex@example.com', workspaces: [{ gid: 'w1', name: 'Studio' }], connected: true, needsReconnect: false }
const asanaOptions: Record<string, Options> = {
  '': { atelierProjects: [], workspaces: [{ gid: 'w1', name: 'Studio' }], projects: [{ gid: 'p1', name: 'Course Ops' }, { gid: 'p2', name: 'Launch' }],
    users: [{ gid: 'u-alex', name: 'Alex', email: 'alex@example.com' }, { gid: 'u-mina', name: 'Mina', email: 'mina@example.com' }, { gid: 'u-kai', name: 'Kai', email: null }] },
  p1: { atelierProjects: [], sections: [{ gid: 's-todo', name: 'To do' }] },
  p2: { atelierProjects: [], sections: [{ gid: 's-doing', name: 'Doing' }, { gid: 's-review', name: 'Review' }, { gid: 's-done', name: 'Done' }] }
}
const atelierProjects = [{ id: 'ap1', name: 'Courses' }, { id: 'ap2', name: 'Growth' }]
const workflows: Record<string, Array<{ id: string; name: string }>> = {
  ap1: [{ id: 'wf-dev', name: 'Code change' }],
  ap2: [{ id: 'wf-copy', name: 'Copywriting' }, { id: 'wf-research', name: 'Research' }]
}

const view = (patch: Partial<SyncView> = {}): SyncView => ({
  supported: { oauth: true }, redirectUri: 'urn:ietf:wg:oauth:2.0:oob', app: { clientId: 'client', scopeMode: 'scoped' },
  accounts: [account], rules: [], lastRun: null, running: false, ...patch
})

function rule(id: string, patch: Partial<Rule> = {}): Rule {
  return {
    id, name: '', enabled: true, accountId: 'acct-1', workspaceGid: 'w1', projectGid: 'p1', assigneeGids: ['u-alex'], statusMode: 'all', sectionGids: [],
    atelierProjectId: 'ap1', workflowIds: ['wf-dev'], writeback: false, limit: 20,
    labels: { project: 'Course Ops', atelierProject: 'Courses', assignees: { 'u-alex': 'Alex' }, sections: {}, workflows: { 'wf-dev': 'Code change' } }, ...patch
  }
}

/** An in-memory host: settings writes replace the state the page reads; `handlers` override single procedures. */
function host(initial: SyncView, handlers: Record<string, Handler> = {}) {
  let state = initial
  const defaults: Record<string, Handler> = {
    state: () => state,
    saveRules: input => (state = { ...state, rules: input.rules }),
    saveApp: input => (state = { ...state, app: { clientId: input.clientId, scopeMode: input.scopeMode } }),
    startConnect: () => ({ url: 'https://app.asana.com/-/oauth_authorize?client_id=client&state=s1' }),
    finishConnect: () => (state = { ...state, accounts: [account] }),
    options: input => input.accountId
      ? { ...asanaOptions[''], ...(input.projectGid ? asanaOptions[input.projectGid] : {}), atelierProjects }
      : { atelierProjects, ...(input.atelierProjectId ? { workflows: workflows[input.atelierProjectId] } : {}) }
  }
  const call = vi.fn<ViewBridge['call']>(async (path, input, requestId) => {
    const name = path.replace('atelier-asana-sync.', '')
    return (handlers[name] ?? defaults[name])(input, requestId)
  })
  return { call, current: () => state }
}

function mount(call: ViewBridge['call'], params: Record<string, string> = {}) {
  const openExternal = vi.fn()
  const bridge: ViewBridge = { call, openExternal, emit: vi.fn(), onState(listener) { listener({ active: true, params, revision: 1 }); return () => {} } }
  render(<AsanaSyncSettings view={bridge}/>)
  return { openExternal }
}

it('opens only the account from the reconnect notice', async () => {
  const target = { ...account, id: 'acct-2', name: 'Mina', email: 'mina@example.org', needsReconnect: true }
  const { call } = host(view({ accounts: [account, target] }))
  mount(call, { connectionId: target.id })
  fireEvent.click(await screen.findByRole('button', { name: '重新連接' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.startConnect', { accountId: target.id }, expect.any(String)))
})

async function openAccount(index = 0) {
  await waitFor(() => expect(document.querySelectorAll('[data-part=connection-row]').length).toBeGreaterThan(index))
  fireEvent.click(document.querySelectorAll('[data-part=connection-row]')[index])
}

const editor = () => screen.getByRole('button', { name: '儲存規則' }).closest('.editor') as HTMLElement
const saveCalls = (call: ReturnType<typeof host>['call']) => call.mock.calls.filter(([path]) => path === 'atelier-asana-sync.saveRules')

async function choose(label: string, option: string) {
  // A field can appear only once the options load (the workspace field needs two workspaces).
  fireEvent.click(await within(editor()).findByRole('button', { name: new RegExp(label) }))
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

async function pick(field: RegExp, choices: RegExp[]) {
  fireEvent.click(within(editor()).getByRole('button', { name: field }))
  const dialog = screen.getByRole('dialog')
  for (const choice of choices) fireEvent.click(await within(dialog).findByRole('checkbox', { name: choice }))
  fireEvent.click(within(dialog).getByRole('button', { name: '套用' }))
}

it('builds rule A (one assignee, all statuses, one workflow, import only) and rule B (two assignees and statuses, Jev picks, writeback)', async () => {
  const { call, current } = host(view())
  mount(call)
  await openAccount()
  fireEvent.click(await screen.findByRole('button', { name: '新增規則' }))
  expect(await screen.findByRole('heading', { name: '新增規則' })).toBeInTheDocument()

  await choose('Asana 專案', 'Course Ops')
  await pick(/^指派給/, [/^Alex（我）/])
  expect(within(editor()).getByRole('button', { name: /^Asana 狀態/ })).toHaveTextContent('全部狀態')
  await choose('Atelier 專案', 'Courses')
  await pick(/^工作流程/, [/^Code change/])
  expect(screen.getByText('直接使用「Code change」處理匯入的任務。')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '回寫 Asana' })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText('這條規則只從 Asana 匯入任務。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current().rules).toHaveLength(1))
  expect(saveCalls(call)[0]).toEqual(['atelier-asana-sync.saveRules', { rules: [expect.objectContaining({
    projectGid: 'p1', assigneeGids: ['u-alex'], statusMode: 'all', sectionGids: [], atelierProjectId: 'ap1', workflowIds: ['wf-dev'], writeback: false, enabled: true, name: 'Course Ops'
  })] }, expect.any(String)])
  expect(await screen.findByText('已儲存')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '新增規則' }))
  await choose('Asana 專案', 'Launch')
  await pick(/^指派給/, [/^Alex（我）/, /^Mina/])
  await pick(/^Asana 狀態/, [/^Doing/, /^Review/])
  await choose('Atelier 專案', 'Growth')
  await pick(/^工作流程/, [/^Copywriting/, /^Research/])
  expect(screen.getByText('每張匯入的任務，由 Jev 從這 2 個工作流程中選擇一個。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('switch', { name: '回寫 Asana' }))
  expect(screen.getByText('僅更新由這條規則匯入的原始任務。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current().rules).toHaveLength(2))
  const [first, second] = current().rules
  expect(first.projectGid).toBe('p1')
  expect(second).toEqual(expect.objectContaining({
    projectGid: 'p2', assigneeGids: ['u-alex', 'u-mina'], statusMode: 'sections', sectionGids: ['s-doing', 's-review'],
    atelierProjectId: 'ap2', workflowIds: ['wf-copy', 'wf-research'], writeback: true
  }))
  expect(second.labels.sections).toEqual({ 's-doing': 'Doing', 's-review': 'Review' })
  expect(screen.getByText('同一張任務符合多條規則時，採用最上方的規則。')).toBeInTheDocument()
})

it('requires another workflow after switching projects and prevents clearing the last choice', async () => {
  const { call, current } = host(view({ rules: [rule('rule-a')] }))
  mount(call)
  await openAccount()
  fireEvent.click(await screen.findByRole('button', { name: /^工作流程/ }))
  const picker = within(screen.getByRole('dialog'))
  const selected = await picker.findByRole('checkbox', { name: 'Code change' })
  expect(picker.getAllByRole('checkbox')).toEqual([selected])
  fireEvent.click(selected)
  expect(picker.getByRole('button', { name: '套用' })).toBeDisabled()
  fireEvent.click(picker.getByRole('button', { name: '取消' }))
  await choose('Atelier 專案', 'Growth')
  fireEvent.click(screen.getByRole('button', { name: '預覽符合任務' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  expect(call.mock.calls.some(([path]) => path === 'atelier-asana-sync.preview')).toBe(false)
  expect(saveCalls(call)).toHaveLength(0)
  await pick(/^工作流程/, [/^Research/])
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current().rules[0]).toMatchObject({ atelierProjectId: 'ap2', workflowIds: ['wf-research'] }))
})

it('previews a rule with the rules above it and names the rule that owns an overlapping task', async () => {
  const a = rule('rule-a'), b = rule('rule-b', { projectGid: 'p2', statusMode: 'sections', sectionGids: ['s-doing'], writeback: true,
    labels: { ...rule('x').labels, project: 'Launch', sections: { 's-doing': 'Doing' } } })
  let previews = 0
  const preview: Preview = { total: 3, counts: { new: 1, linked: 1, higher: 1, deferred: 0 }, tasks: [
    { gid: 't1', name: 'Write outline', assignee: 'Alex', section: 'Doing', status: 'new' },
    { gid: 't2', name: 'Record intro', assignee: 'Alex', section: 'Doing', status: 'linked' },
    { gid: 't3', name: 'Edit video', assignee: 'Alex', section: 'Doing', status: 'higher', owner: 'Course Ops' }
  ] }
  const { call } = host(view({ rules: [a, b] }), { preview: () => { if (++previews === 1) throw new Error('Asana 讀取失敗，請稍後再試。'); return preview } })
  mount(call)
  await openAccount()
  fireEvent.click(await screen.findByRole('button', { name: /Launch/ }))
  fireEvent.click(screen.getByRole('button', { name: '預覽符合任務' }))
  expect(await screen.findByText('預覽沒有完成：Asana 讀取失敗，請稍後再試。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重試預覽' }))
  expect(await screen.findByText('3 張符合匯入條件')).toBeInTheDocument()
  expect(call).toHaveBeenCalledWith('atelier-asana-sync.preview', { rules: [a, { ...b, name: 'Launch' }], index: 1 })
  expect(screen.getByText('1 張會匯入、1 張已匯入、1 張由上方規則處理')).toBeInTheDocument()
  expect(screen.getByText('由上方規則「Course Ops」處理')).toBeInTheDocument()
  expect(screen.getByText('目的地為「Courses」，匯入並回寫。')).toBeInTheDocument()
  expect(saveCalls(call)).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '返回規則' }))
  expect(screen.getByRole('heading', { name: 'Launch' })).toBeInTheDocument()
})

it('asks before discarding edits, reorders by saving the new order, and deletes after a confirmation', async () => {
  const a = rule('rule-a'), b = rule('rule-b', { projectGid: 'p2', labels: { ...rule('x').labels, project: 'Launch' } })
  const { call, current } = host(view({ rules: [a, b] }))
  mount(call)
  await openAccount()
  expect(await screen.findByRole('heading', { name: 'Course Ops' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('switch', { name: '回寫 Asana' }))
  fireEvent.click(screen.getByRole('button', { name: /Launch/ }))
  expect(screen.getByRole('alertdialog', { name: '捨棄變更？' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '繼續編輯' }))
  expect(screen.getByRole('heading', { name: 'Course Ops' })).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '回寫 Asana' })).toHaveAttribute('aria-checked', 'true')
  fireEvent.click(screen.getByRole('button', { name: /Launch/ }))
  fireEvent.click(screen.getByRole('button', { name: '捨棄變更' }))
  expect(screen.getByRole('heading', { name: 'Launch' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '上移規則' }))
  await waitFor(() => expect(current().rules.map(row => row.id)).toEqual(['rule-b', 'rule-a']))
  expect(screen.getByRole('heading', { name: 'Launch' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '刪除規則' }))
  const confirm = screen.getByRole('alertdialog', { name: '刪除「Launch」？' })
  expect(within(confirm).getByText('已匯入的任務會留在 Atelier，但這條規則不再匯入或回寫。')).toBeInTheDocument()
  fireEvent.click(within(confirm).getByRole('button', { name: '刪除規則' }))
  await waitFor(() => expect(current().rules.map(row => row.id)).toEqual(['rule-a']))
  expect(await screen.findByRole('heading', { name: 'Course Ops' })).toBeInTheDocument()
})

it('connects an account: saves the Asana app, opens consent in the browser, then finishes with the pasted code', async () => {
  const { call } = host(view({ app: null, accounts: [] }))
  const { openExternal } = mount(call)
  expect(await screen.findByRole('heading', { name: '連線帳號' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '同步規則' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '設定 Asana 應用程式' }))
  expect(screen.getByText(/urn:ietf:wg:oauth:2.0:oob/)).toHaveTextContent(SCOPES)
  fireEvent.change(screen.getByRole('textbox', { name: '用戶端 ID' }), { target: { value: 'client-1' } })
  fireEvent.change(screen.getByLabelText('用戶端密鑰'), { target: { value: 'secret-1' } })
  fireEvent.click(screen.getByRole('button', { name: /授權範圍/ }))
  fireEvent.click(await screen.findByRole('option', { name: '完整權限（舊應用程式）' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存應用程式設定' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.saveApp', { clientId: 'client-1', clientSecret: 'secret-1', scopeMode: 'full' }, expect.any(String)))

  fireEvent.click(await screen.findByRole('button', { name: '用 Asana 登入' }))
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('https://app.asana.com/-/oauth_authorize?client_id=client&state=s1'))
  fireEvent.click(screen.getByRole('button', { name: '開啟 Asana 授權頁' }))
  expect(openExternal).toHaveBeenCalledTimes(2)
  expect(openExternal.mock.calls[1]).toEqual(openExternal.mock.calls[0])
  expect(call.mock.calls.filter(([path]) => path.endsWith('.startConnect'))).toHaveLength(1)
  fireEvent.change(screen.getByRole('textbox', { name: '貼上 Asana 顯示的授權碼' }), { target: { value: 'code-1' } })
  fireEvent.click(screen.getByRole('button', { name: '完成連線' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.finishConnect', { code: 'code-1' }, expect.any(String)))
  expect(await screen.findByRole('button', { name: /^Alex/ })).toHaveTextContent('已連線')
  expect(screen.queryByRole('heading', { name: '新增規則' })).not.toBeInTheDocument()
  await openAccount()
  fireEvent.click(screen.getByRole('button', { name: '新增規則' }))
  expect(screen.getByRole('heading', { name: '新增規則' })).toBeInTheDocument()
  await choose('Asana 專案', 'Course Ops')
  expect(within(editor()).getByRole('button', { name: /Asana 專案/ })).toHaveTextContent('Course Ops')
})

it('keeps an unsaved rule when returning to the list and reopening the account', async () => {
  const { call } = host(view({ rules: [rule('rule-a')] }))
  mount(call)
  await openAccount()
  fireEvent.click(await screen.findByRole('switch', { name: '回寫 Asana' }))
  fireEvent.click(screen.getByRole('button', { name: '返回連線帳號' }))
  expect(screen.queryByRole('switch', { name: '回寫 Asana' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Alex/ })).toHaveFocus()
  await openAccount()
  expect(await screen.findByRole('switch', { name: '回寫 Asana' })).toHaveAttribute('aria-checked', 'true')
  expect(saveCalls(call)).toHaveLength(0)
})

it('leaves rule options unloaded until requested and guards cancellation of the first draft', async () => {
  const { call } = host(view())
  mount(call)
  await openAccount()
  const add = await screen.findByRole('button', { name: '新增規則' })
  expect(call.mock.calls.some(([path]) => path.endsWith('.options'))).toBe(false)
  fireEvent.click(add)
  fireEvent.click(await screen.findByRole('switch', { name: '回寫 Asana' }))
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  const dialog = screen.getByRole('alertdialog', { name: '捨棄變更？' })
  fireEvent.click(within(dialog).getByRole('button', { name: '捨棄變更' }))
  expect(screen.queryByRole('button', { name: '儲存規則' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '新增規則' })).toBeEnabled()
  expect(saveCalls(call)).toHaveLength(0)
})

it('disconnects only after a confirmation that names the consequence', async () => {
  const { call } = host(view({ rules: [rule('rule-a')] }), { disconnect: () => view({ accounts: [{ ...account, connected: false }], rules: [rule('rule-a')] }) })
  mount(call)
  fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }))
  expect(screen.getByRole('heading', { name: '帳號設定' })).toBeInTheDocument()
  expect(screen.getByText('中斷後這個帳號的規則停止同步，已匯入的任務保留。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '中斷連線' }))
  const confirm = screen.getByRole('alertdialog', { name: '中斷「Alex」？' })
  expect(call).not.toHaveBeenCalledWith('atelier-asana-sync.disconnect', expect.anything(), expect.anything())
  fireEvent.click(within(confirm).getByRole('button', { name: '中斷連線' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.disconnect', { accountId: 'acct-1' }, expect.any(String)))
  expect(await within(screen.getByRole('main')).findByText('已中斷連線')).toBeInTheDocument()
})

it('connects and switches accounts through the vault picker, without an Asana app', async () => {
  const vaultAccount: Account = { ...account, kind: 'vault', credential: { name: 'STUDIO_ASANA', projectName: 'Courses' } }
  const { call } = host(view({ supported: { oauth: true, vault: true }, app: null, accounts: [] }), {
    connectItem: () => view({ supported: { oauth: true, vault: true }, app: null, accounts: [vaultAccount] })
  })
  const requestHost = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('保管庫選擇視窗已開啟。')).mockResolvedValue({ id: 'grant-1' })
  vi.stubGlobal('atelierView', { requestHost })
  mount(call)
  const add = await screen.findByRole('button', { name: '選擇 Asana 個人存取權杖' })
  expect(screen.queryByRole('textbox', { name: '用戶端 ID' })).not.toBeInTheDocument()
  fireEvent.click(add)
  fireEvent.click(add)
  expect(await screen.findByText('保管庫選擇視窗已開啟。')).toBeInTheDocument()
  expect(call).not.toHaveBeenCalledWith('atelier-asana-sync.connectItem', expect.anything(), expect.anything())
  fireEvent.click(add)
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.connectItem', { credential: 'grant-1' }, expect.any(String)))

  fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }))
  expect(screen.getByText('STUDIO_ASANA · Courses')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重新連接' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '更換保管庫項目' }))
  await waitFor(() => expect(call).toHaveBeenCalledWith('atelier-asana-sync.connectItem', { credential: 'grant-1', accountId: 'acct-1' }, expect.any(String)))
  vi.unstubAllGlobals()
})

it('keeps an edited OAuth app intact while checking an account', async () => {
  const { call } = host(view({ supported: { oauth: true, vault: true } }))
  mount(call)
  expect(await screen.findByRole('button', { name: '用 Asana 登入' })).toBeEnabled()
  expect(screen.getByText('權杖與應用程式設定')).toBeVisible()
  expect(screen.getByRole('button', { name: '選擇 Asana 個人存取權杖' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '變更應用程式設定' }))
  fireEvent.change(screen.getByRole('textbox', { name: '用戶端 ID' }), { target: { value: 'new-client' } })
  fireEvent.click(screen.getByRole('button', { name: /^Alex/ }))
  fireEvent.click(screen.getByRole('button', { name: '返回連線帳號' }))
  expect(await screen.findByRole('textbox', { name: '用戶端 ID' })).toHaveValue('new-client')
  expect(call.mock.calls.some(([path]) => path.endsWith('.saveApp'))).toBe(false)
})

it('hides the vault choice where Atelier has no picker', async () => {
  const { call } = host(view())
  mount(call)
  fireEvent.click(await screen.findByRole('button', { name: /^Alex/ }))
  expect(screen.getByRole('button', { name: '重新連接' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /保管庫項目/ })).not.toBeInTheDocument()
})

it('retries a save whose answer was lost as the same request, and a refused save can be dismissed', async () => {
  let attempts = 0
  const { call, current } = host(view({ rules: [rule('rule-a')] }), {
    saveRules: input => {
      attempts++
      if (attempts === 1) throw new Error('連線中斷')
      if (attempts === 3) throw Object.assign(new Error('規則太多'), { definitive: true })
      return view({ rules: input.rules })
    }
  })
  mount(call)
  await openAccount()
  await screen.findByRole('heading', { name: 'Course Ops' })
  fireEvent.click(screen.getByRole('switch', { name: '回寫 Asana' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  expect(await screen.findByText('主機可能已收到變更，請確認結果。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '儲存規則' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '確認上次變更' }))
  await waitFor(() => expect(saveCalls(call)).toHaveLength(2))
  const [[, , firstId], [, , retryId]] = saveCalls(call)
  expect(retryId).toBe(firstId)
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(current).toBeDefined()

  fireEvent.click(screen.getByRole('switch', { name: '啟用這條規則' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  expect(await screen.findByText('規則太多')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '確認上次變更' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '知道了' }))
  expect(screen.queryByText('規則太多')).not.toBeInTheDocument()
  expect(screen.getByText('有尚未儲存的變更')).toBeInTheDocument()
})

it('shows only the newest option answer, and keeps a saved choice the account no longer offers', async () => {
  const held: Array<() => void> = []
  let firstProjectRead = true
  const { call } = host(view({ rules: [rule('rule-a', { assigneeGids: ['u-alex', 'u-gone'], labels: { ...rule('x').labels, assignees: { 'u-alex': 'Alex', 'u-gone': 'Former member' } } })] }), {
    options: input => {
      if (!input.accountId) return { atelierProjects, ...(input.atelierProjectId ? { workflows: workflows[input.atelierProjectId] } : {}) }
      const answer = { ...asanaOptions[''], ...(input.projectGid ? asanaOptions[input.projectGid] : {}), atelierProjects }
      if (input.projectGid !== 'p1' || firstProjectRead) { if (input.projectGid === 'p1') firstProjectRead = false; return answer }
      // Going back to the first project is answered only after the switch that follows it.
      return new Promise(resolve => held.push(() => resolve(answer)))
    }
  })
  mount(call)
  await openAccount()
  await screen.findByRole('heading', { name: 'Course Ops' })
  await choose('Asana 專案', 'Launch')
  await choose('Asana 專案', 'Course Ops')
  await waitFor(() => expect(held).toHaveLength(1))
  await choose('Asana 專案', 'Launch')
  await waitFor(() => expect(call.mock.calls.filter(([path, input]) => path === 'atelier-asana-sync.options' && input?.projectGid === 'p2')).toHaveLength(2))
  await act(async () => { held.forEach(resolve => resolve()) })
  fireEvent.click(within(editor()).getByRole('button', { name: /^Asana 狀態/ }))
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByRole('checkbox', { name: /^Doing/ })).toBeInTheDocument()
  expect(within(dialog).queryByRole('checkbox', { name: /^To do/ })).not.toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

  fireEvent.click(within(editor()).getByRole('button', { name: /^指派給/ }))
  expect(within(screen.getByRole('dialog')).getByRole('checkbox', { name: /^Former member 目前無法選用/ })).toBeChecked()
})

it('offers a workspace the account joined after it connected, from the live options', async () => {
  const { call, current } = host(view({ rules: [rule('rule-a')] }), {
    options: input => input.accountId
      ? { ...asanaOptions[''], workspaces: [{ gid: 'w1', name: 'Studio' }, { gid: 'w2', name: 'Marketing' }], ...(input.projectGid ? asanaOptions[input.projectGid] : {}), atelierProjects }
      : { atelierProjects, ...(input.atelierProjectId ? { workflows: workflows[input.atelierProjectId] } : {}) }
  })
  mount(call)
  await openAccount()
  await screen.findByRole('heading', { name: 'Course Ops' })
  await choose('Asana 工作區', 'Marketing')
  await waitFor(() => expect(call.mock.calls.some(([path, input]) => path === 'atelier-asana-sync.options' && input?.workspaceGid === 'w2')).toBe(true))
  await choose('Asana 專案', 'Launch')
  await pick(/^指派給/, [/^Alex/])
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current().rules[0]).toMatchObject({ workspaceGid: 'w2', projectGid: 'p2', assigneeGids: ['u-alex'] }))
})

it('reads the last run and starts a sync on request', async () => {
  const lastRun = { at: Date.UTC(2026, 11, 9, 2, 5), trigger: 'schedule', ok: false, failure: 'jev' as const, rules: { 'rule-a': { fetched: 2, eligible: 2, imported: 1, alreadyLinked: 1, claimedByHigher: 0, deferred: 0, failed: 1, failure: 'jev' as const } },
    totals: { imported: 1 }, writeback: { completed: 2, failed: 0 } }
  const { call } = host(view({ rules: [rule('rule-a')], lastRun }), { runNow: () => view({ rules: [rule('rule-a')], lastRun, running: true }) })
  mount(call)
  await openAccount()
  expect(await screen.findByText(/^上次同步 .* · 匯入 1 張 · 回寫 2 張$/)).toBeInTheDocument()
  expect(screen.getAllByText('Jev 無法選流程，請確認 Jev 選路擴充已啟用')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '立即同步' }))
  expect(await screen.findByText('正在同步…')).toBeInTheDocument()
  expect(call).toHaveBeenCalledWith('atelier-asana-sync.runNow', {}, expect.any(String))
})

it.each(['wf-dev', undefined])('opens a migrated rule with workflow %s and saves an eligible choice', async workflowId => {
  const migrated = migrateLegacy({ enabled: true, atelierProjectId: 'ap1', credentialName: 'ASANA_TOKEN', workspaceGid: '10', assigneeGid: '900', workflowId }, [])
  const legacy: Account = { id: migrated.accounts[0].id, kind: 'legacy', name: null, email: null, workspaces: [{ gid: '10', name: null }], connected: true, needsReconnect: false }
  const { call, current } = host(view({ accounts: [legacy], rules: migrated.rules as Rule[] }))
  mount(call)
  await openAccount()
  expect(await screen.findByRole('button', { name: '儲存規則' })).toBeInTheDocument()
  expect(screen.getAllByText('指派給我的工作').length).toBeGreaterThan(0)
  fireEvent.click(within(editor()).getByRole('button', { name: /^工作流程/ }))
  const picker = within(screen.getByRole('dialog'))
  const option = await picker.findByRole('checkbox', { name: 'Code change' })
  if (workflowId) {
    expect(option).toBeChecked()
    fireEvent.click(picker.getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('switch', { name: '啟用這條規則' }))
  } else {
    expect(option).not.toBeChecked()
    expect(picker.getByRole('button', { name: '套用' })).toBeDisabled()
    fireEvent.click(option)
    fireEvent.click(picker.getByRole('button', { name: '套用' }))
  }
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(saveCalls(call)).toHaveLength(1))
  expect(current().rules[0]).toMatchObject({ id: migrated.rules[0].id, workflowIds: ['wf-dev'], writeback: false })
})

it.each(['900', undefined])('pauses a migrated rule without a workflow (assignee %s) but blocks preview and reactivation', async assigneeGid => {
  const migrated = migrateLegacy({ enabled: true, atelierProjectId: 'ap1', credentialName: 'ASANA_TOKEN', workspaceGid: '10', assigneeGid }, [])
  const legacy: Account = { id: migrated.accounts[0].id, kind: 'legacy', name: null, email: null, workspaces: [{ gid: '10', name: null }], connected: true, needsReconnect: false }
  const { call, current } = host(view({ accounts: [legacy], rules: migrated.rules as Rule[] }))
  mount(call)
  await openAccount()
  fireEvent.click(await screen.findByRole('switch', { name: '啟用這條規則' }))
  fireEvent.click(screen.getByRole('button', { name: '預覽符合任務' }))
  expect(call).not.toHaveBeenCalledWith('atelier-asana-sync.preview', expect.anything(), expect.anything())
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(saveCalls(call)).toHaveLength(1))
  expect(current().rules[0]).toMatchObject({ id: migrated.rules[0].id, enabled: false, workflowIds: [] })
  await waitFor(() => expect(screen.getByRole('button', { name: '儲存規則' })).toBeDisabled())

  fireEvent.click(screen.getByRole('switch', { name: '啟用這條規則' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  expect(current().rules[0].enabled).toBe(false)
  expect(saveCalls(call)).toHaveLength(1)
})

it('edits the rule name where it is shown without publishing unsaved sync policy changes', async () => {
  const { call, current } = host(view({ rules: [rule('rule-a')] }))
  mount(call)
  await openAccount()
  const input = await screen.findByRole('textbox', { name: '規則名稱' })
  expect(input).toHaveValue('Course Ops')
  expect(editor().querySelectorAll('.prop-bar')).toHaveLength(2)
  input.focus()
  fireEvent.change(input, { target: { value: 'Draft' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).toHaveValue('Course Ops')
  expect(saveCalls(call)).toHaveLength(0)
  input.focus()
  fireEvent.change(input, { target: { value: 'Incoming tasks' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(current().rules[0].name).toBe('Incoming tasks'))
  expect(saveCalls(call)).toHaveLength(1)
  fireEvent.click(screen.getByRole('switch', { name: '回寫 Asana' }))
  fireEvent.change(input, { target: { value: 'Publish later' } })
  fireEvent.blur(input)
  expect(input).toHaveValue('Publish later')
  expect(saveCalls(call)).toHaveLength(1)
  expect(current().rules[0].writeback).toBe(false)
})

it('turns on comments that tag me per rule, only where Atelier supports it, and names a refused search', async () => {
  const older = host(view({ rules: [rule('r1')] }))
  mount(older.call)
  await openAccount()
  await screen.findByRole('switch', { name: '回寫 Asana' })
  expect(screen.queryByRole('switch', { name: '處理 tag 我的留言' })).toBeNull()
  cleanup()

  const run = { at: 1, trigger: 'scheduled', ok: false, totals: { imported: 0, mentions: 2 }, writeback: { completed: 0, failed: 0 },
    rules: { r1: { fetched: 0, eligible: 0, imported: 0, alreadyLinked: 0, claimedByHigher: 0, deferred: 0, failed: 0, mentionFailure: 'mentions' as const, mentionStatus: 402 } } }
  const current = host(view({ supported: { oauth: true, mentions: true }, rules: [rule('r1')], lastRun: run }))
  mount(current.call)
  await openAccount()
  const toggle = await screen.findByRole('switch', { name: '處理 tag 我的留言' })
  expect(toggle).not.toBeChecked()
  expect(screen.getByText(/tag 我的留言 2 筆/)).toBeInTheDocument()
  expect(screen.getByText(/Asana 不允許這個帳號搜尋任務或讀取留言/)).toBeInTheDocument()
  fireEvent.click(toggle)
  expect(toggle).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current.current().rules[0].mentions).toBe(true))
})

it('opens only the chosen account’s sources, preserves other rules and orders across accounts', async () => {
  const second = { ...account, id: 'acct-2', name: 'Mina', email: 'mina@example.org' }
  const a = rule('rule-a', { name: 'First' })
  const b = rule('rule-b', { name: 'Second', accountId: second.id })
  const c = rule('rule-c', { name: 'Other project', projectGid: 'p2', accountId: second.id })
  const { call, current } = host(view({ accounts: [account, second], rules: [a, b, c] }))
  mount(call)
  expect(await screen.findByRole('button', { name: /^Mina/ })).toHaveTextContent('2 條同步規則')
  fireEvent.click(screen.getByRole('button', { name: /Second/ }))
  fireEvent.click(screen.getByRole('button', { name: '上移規則' }))
  await waitFor(() => expect(current().rules).toEqual([b, a, c]))
  await openAccount(1)
  expect(screen.queryByRole('button', { name: /First/ })).toBeNull()
  expect(screen.getByRole('button', { name: /Other project/ })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('switch', { name: '啟用這條規則' }))
  fireEvent.click(screen.getByRole('button', { name: '儲存規則' }))
  await waitFor(() => expect(current().rules).toEqual([{ ...b, enabled: false }, a, c]))
  fireEvent.click(screen.getByRole('button', { name: '新增規則' }))
  await choose('Asana 專案', 'Launch')
  expect(call.mock.calls.filter(([path, args]) => path.endsWith('.options') && args.accountId)
    .every(([, args]) => args.accountId === second.id)).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '返回連線帳號' }))
  await openAccount(0)
  expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Second/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '返回連線帳號' }))
  await openAccount(1)
  expect(screen.getByRole('heading', { name: '新增規則' })).toBeInTheDocument()
  expect(within(editor()).getByRole('button', { name: /Asana 專案/ })).toHaveTextContent('Launch')
})
