import { ArrowLeftRight, ChevronDown, ListFilter, ScanSearch, Workflow } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Account, Choice, Options, Preview, Rule } from './contracts'
import { MultiField, Picker } from './Picker'
import { ALL, ALL_LABEL, assigneeText, directionText, limits, missingChoice, routeText, statusText, withDraft, workspaceWide } from './rule-model'
import { message, type AsanaSync } from './useAsanaSync'

type Loaded = { key: string; value: Options | null; error: string | null; loading: boolean }

/** Keeps the last answer on screen while the next one loads; a slower, older answer never replaces a newer one. */
function useOptions(sync: AsanaSync, key: string, input: Record<string, unknown>, enabled: boolean) {
  const [state, setState] = useState<Loaded>({ key: '', value: null, error: null, loading: false })
  const sequence = useRef(0)
  const inputRef = useRef(input)
  inputRef.current = input
  const load = useCallback(() => {
    const ticket = ++sequence.current
    setState(current => ({ ...current, error: null, loading: true }))
    sync.read<Options>('options', inputRef.current).then(
      value => { if (ticket === sequence.current) setState({ key, value, error: null, loading: false }) },
      error => { if (ticket === sequence.current) setState(current => ({ ...current, error: message(error), loading: false })) }
    )
  }, [sync.read, key])
  useEffect(() => { if (enabled) load() }, [load, enabled])
  return { ...state, retry: load }
}

/** Selected ids the live list no longer offers stay visible, so they can be removed. */
function withSelected(choices: Choice[], ids: string[], labels: Record<string, string>, loading: boolean): Choice[] {
  const missing = ids.filter(id => !choices.some(choice => choice.id === id))
    .map(id => ({ id, name: labels[id] ?? '未知', detail: loading ? null : '目前無法選用' }))
  return [...choices, ...missing]
}

function Select({ label, value, children, disabled, onChange }: { label: string; value: string; children: ReactNode; disabled?: boolean; onChange: (value: string) => void }) {
  return <label>{label}
    <span className="field">
      <select value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>{children}</select>
      <ChevronDown aria-hidden="true"/>
    </span>
  </label>
}

export function Toggle({ label, on, onText, offText, disabled, onChange }: { label: string; on: boolean; onText: string; offText: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" className="toggle" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}>
    <span className="track" aria-hidden="true"><i/></span>{on ? onText : offText}
  </button>
}

type Open = 'assignees' | 'status' | 'workflows' | null

export function RuleEditor({ sync, accounts, saved, draft, isNew, dirty, title, notice, onChange }: {
  sync: AsanaSync; accounts: Account[]; saved: Rule[]; draft: Rule; isNew: boolean; dirty: boolean; title: string; notice?: ReactNode
  onChange: (rule: Rule) => void
}) {
  const [open, setOpen] = useState<Open>(null)
  const [note, setNote] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const [preview, setPreview] = useState<{ result: Preview | null; error: string | null; rules: Rule[]; index: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const busy = Boolean(sync.writing) || sync.uncertain
  const lock = sync.lockedLook || sync.uncertain

  const account = accounts.find(row => row.id === draft.accountId)
  const asanaKey = `${draft.accountId}|${draft.workspaceGid}|${draft.projectGid ?? ''}`
  const asana = useOptions(sync, asanaKey, { accountId: draft.accountId, workspaceGid: draft.workspaceGid, projectGid: draft.projectGid }, sync.active && Boolean(draft.accountId))
  const atelier = useOptions(sync, draft.atelierProjectId, { atelierProjectId: draft.atelierProjectId }, sync.active)
  // Each list belongs to the choice above it; an older answer is shown only where it still applies.
  const sameWorkspace = asana.key.startsWith(`${draft.accountId}|${draft.workspaceGid}|`)
  const projects = sameWorkspace ? asana.value?.projects ?? [] : []
  const users = sameWorkspace ? asana.value?.users ?? [] : []
  const sections = asana.key === asanaKey ? asana.value?.sections ?? [] : []
  const workflows = atelier.key === draft.atelierProjectId ? atelier.value?.workflows ?? [] : []
  const atelierProjects = atelier.value?.atelierProjects ?? []
  // The account's workspaces as read now, else as of its login; the chosen one stays listed.
  const knownWorkspaces = (asana.key.startsWith(`${draft.accountId}|`) ? asana.value?.workspaces : undefined) ?? account?.workspaces ?? []
  const workspaces = draft.workspaceGid && !knownWorkspaces.some(row => row.gid === draft.workspaceGid)
    ? [...knownWorkspaces, { gid: draft.workspaceGid, name: null }] : knownWorkspaces

  const edit = (patch: Partial<Rule>) => { setNote(null); setJustSaved(false); onChange({ ...draft, ...patch, labels: { ...draft.labels, ...patch.labels } }) }
  const labelsFor = (ids: string[], choices: Choice[], fallback: Record<string, string>) =>
    Object.fromEntries(ids.map(id => [id, choices.find(choice => choice.id === id)?.name ?? fallback[id] ?? '未知']))

  const me = account?.email?.toLowerCase()
  const userChoices = withSelected(users.map(user => ({ id: user.gid, name: me && user.email?.toLowerCase() === me ? `${user.name}（我）` : user.name, detail: user.email })),
    draft.assigneeGids, draft.labels.assignees, asana.loading)
  const statusChoices = [{ id: ALL, name: ALL_LABEL }, ...withSelected(sections.map(row => ({ id: row.gid, name: row.name })), draft.sectionGids, draft.labels.sections, asana.loading)]
  const workflowChoices = withSelected(workflows.map(row => ({ id: row.id, name: row.name })), draft.workflowIds, draft.labels.workflows, atelier.loading)
  const workflowNames = draft.workflowIds.map(id => workflowChoices.find(row => row.id === id)?.name ?? '未知')
  const unavailable = atelier.key === draft.atelierProjectId && !!atelier.value?.workflows &&
    draft.workflowIds.some(id => !workflows.some(row => row.id === id))
  const projectChoices = draft.projectGid && !projects.some(row => row.gid === draft.projectGid)
    ? [...projects, { gid: draft.projectGid, name: draft.labels.project ?? '未知' }] : projects
  const atelierChoices = draft.atelierProjectId && !atelierProjects.some(row => row.id === draft.atelierProjectId)
    ? [...atelierProjects, { id: draft.atelierProjectId, name: draft.labels.atelierProject ?? '未知' }] : atelierProjects

  const save = async () => {
    if (busy) return
    const missing = missingChoice(draft, saved)
    setNote(missing)
    if (missing) return
    if (await sync.write('saveRules', { rules: withDraft(saved, draft) })) { setJustSaved(true) }
  }
  const runPreview = async () => {
    const missing = missingChoice(draft, saved, true)
    if (missing) { setNote(missing); return }
    const rules = withDraft(saved, draft)
    const index = rules.findIndex(row => row.id === draft.id)
    setPreview({ result: null, error: null, rules, index })
    try {
      const result = await sync.read<Preview>('preview', { rules, index })
      setPreview(current => current?.rules === rules ? { ...current, result } : current)
    } catch (error) {
      setPreview(current => current?.rules === rules ? { ...current, error: message(error) } : current)
    }
  }
  const remove = async () => {
    if (busy) return
    if (await sync.write('saveRules', { rules: saved.filter(row => row.id !== draft.id) })) setConfirmDelete(false)
  }

  if (preview) return <div className="editor">
    <div className="edit-head"><h2>預覽：{title}</h2></div>
    <p className="example">{[title, assigneeText(draft), statusText(draft)].join(' · ')}</p>
    {preview.result ? <>
      <p className="preview-total" role="status">{preview.result.total} 張符合匯入條件</p>
      <PreviewCounts preview={preview.result}/>
      <ul className="preview-list">
        {preview.result.tasks.map(task => <li className="preview-item" key={task.gid}>
          <span>{task.name || '（沒有標題）'}{task.assignee && <small>{task.assignee}</small>}</span>
          <small>{previewStatus(task.status, task.section, task.owner)}</small>
        </li>)}
      </ul>
      {preview.result.total > preview.result.tasks.length && <p className="hint">列出前 {preview.result.tasks.length} 張。</p>}
      <p className="hint">目的地為「{draft.labels.atelierProject ?? '選取的專案'}」，{directionText(draft)}。</p>
    </> : preview.error
      ? <p className="as-error" role="alert">預覽沒有完成：{preview.error}</p>
      : <p className="hint" role="status">正在讀取 Asana 任務…</p>}
    <div className="actions">
      {preview.error && <button type="button" className="as-btn" onClick={() => void runPreview()}>重試預覽</button>}
      <button type="button" className="as-btn primary" onClick={() => setPreview(null)}>返回規則</button>
    </div>
  </div>

  const wide = workspaceWide(draft, saved)
  return <div className="editor">
    {notice}
    <div className="edit-head">
      <h2>{isNew ? '新增規則' : title}</h2>
      <Toggle label="啟用這條規則" on={draft.enabled} onText="已啟用" offText="已暫停" onChange={enabled => edit({ enabled })}/>
    </div>

    <section className="form-section" aria-labelledby="as-match">
      <h3 className="form-title" id="as-match"><ListFilter aria-hidden="true"/>匯入條件</h3>
      {(accounts.length > 1 || workspaces.length > 1) && <div className="fields two">
        {accounts.length > 1 && <Select label="Asana 帳號" value={draft.accountId} onChange={accountId => {
          const next = accounts.find(row => row.id === accountId)
          edit({ accountId, workspaceGid: next?.workspaces?.[0]?.gid ?? '', projectGid: null, assigneeGids: [], sectionGids: [],
            labels: { ...draft.labels, project: null, assignees: {}, sections: {} } })
        }}>
          {accounts.map(row => <option key={row.id} value={row.id}>{row.name ?? row.email ?? 'Asana 帳號'}</option>)}
        </Select>}
        {workspaces.length > 1 && <Select label="Asana 工作區" value={draft.workspaceGid} onChange={workspaceGid =>
          edit({ workspaceGid, projectGid: null, assigneeGids: [], sectionGids: [], labels: { ...draft.labels, project: null, assignees: {}, sections: {} } })}>
          {workspaces.map(row => <option key={row.gid} value={row.gid}>{row.name ?? '工作區'}</option>)}
        </Select>}
      </div>}
      <div className="fields">
        <Select label="Asana 專案" value={draft.projectGid ?? ''} disabled={!draft.accountId} onChange={projectGid => {
          const project = projectChoices.find(row => row.gid === projectGid)
          edit({ projectGid: projectGid || null, sectionGids: [], labels: { ...draft.labels, project: project?.name ?? null, sections: {} } })
        }}>
          {wide ? <option value="">整個工作區</option> : !draft.projectGid && <option value="" disabled>{asana.loading && !projects.length ? '正在讀取專案…' : '請選擇'}</option>}
          {projectChoices.map(row => <option key={row.gid} value={row.gid}>{row.name}</option>)}
        </Select>
        <MultiField label="指派給" values={draft.assigneeGids.map(id => draft.labels.assignees[id] ?? '未知')} open={open === 'assignees'}
          disabled={!draft.workspaceGid} onOpen={() => setOpen(open === 'assignees' ? null : 'assignees')}/>
        <MultiField label="Asana 狀態" values={draft.statusMode === 'all' ? [ALL_LABEL] : draft.sectionGids.map(id => draft.labels.sections[id] ?? '未知')}
          open={open === 'status'} disabled={!draft.projectGid} onOpen={() => setOpen(open === 'status' ? null : 'status')}/>
      </div>
      {asana.error && <OptionsError text={asana.error} onRetry={asana.retry}/>}
      {open === 'assignees' && <Picker title="指派給" note="任務指派給任一位選取的人即符合。" choices={userChoices} selected={draft.assigneeGids}
        max={limits.assignees} loading={asana.loading} onCancel={() => setOpen(null)} onApply={ids => {
          setOpen(null)
          edit({ assigneeGids: ids, labels: { ...draft.labels, assignees: labelsFor(ids, users.map(user => ({ id: user.gid, name: user.name })), draft.labels.assignees) } })
        }}/>}
      {open === 'status' && <Picker title="Asana 狀態" note="選取全部狀態，或指定一個以上的狀態。" choices={statusChoices}
        selected={draft.statusMode === 'all' ? [ALL] : draft.sectionGids} max={limits.sections} exclusive={ALL} loading={asana.loading}
        onCancel={() => setOpen(null)} onApply={ids => {
          setOpen(null)
          if (ids.includes(ALL)) edit({ statusMode: 'all', sectionGids: [], labels: { ...draft.labels, sections: {} } })
          else edit({ statusMode: 'sections', sectionGids: ids, labels: { ...draft.labels, sections: labelsFor(ids, statusChoices, draft.labels.sections) } })
        }}/>}
    </section>

    <section className="form-section" aria-labelledby="as-target">
      <h3 className="form-title" id="as-target"><Workflow aria-hidden="true"/>在 Atelier 建立任務</h3>
      <div className="fields two">
        <Select label="Atelier 專案" value={draft.atelierProjectId} onChange={atelierProjectId => {
          const project = atelierChoices.find(row => row.id === atelierProjectId)
          edit({ atelierProjectId, workflowIds: [], labels: { ...draft.labels, atelierProject: project?.name ?? null, workflows: {} } })
        }}>
          {!draft.atelierProjectId && <option value="" disabled>{atelier.loading && !atelierProjects.length ? '正在讀取專案…' : '請選擇'}</option>}
          {atelierChoices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </Select>
        <MultiField label="工作流程" values={workflowNames} open={open === 'workflows'}
          disabled={!draft.atelierProjectId} onOpen={() => setOpen(open === 'workflows' ? null : 'workflows')}/>
      </div>
      {atelier.error && <OptionsError text={atelier.error} onRetry={atelier.retry}/>}
      {open === 'workflows' && <Picker title="工作流程" note="選一個就直接使用。選多個時，Jev 會為每張任務選一個。可選流程的第一步由 Codex 或 Claude 執行。"
        choices={workflowChoices} selected={draft.workflowIds} max={limits.workflows} loading={atelier.loading}
        onCancel={() => setOpen(null)} onApply={ids => {
          setOpen(null)
          edit({ workflowIds: ids, labels: { ...draft.labels, workflows: labelsFor(ids, workflowChoices, draft.labels.workflows) } })
        }}/>}
      {draft.atelierProjectId && <p className="hint">{unavailable ? '請取消勾選無法使用的流程，並選擇至少一個可用流程。' : routeText(workflowNames)}</p>}
    </section>

    <section className="form-section" aria-labelledby="as-writeback">
      <div className="as-split">
        <h3 className="form-title" id="as-writeback"><ArrowLeftRight aria-hidden="true"/>回寫 Asana</h3>
        <Toggle label="回寫 Asana" on={draft.writeback} onText="已開啟" offText="已關閉" onChange={writeback => edit({ writeback })}/>
      </div>
      {draft.writeback ? <>
        <p className="map"><strong>Atelier 任務完成</strong><span aria-hidden="true">→</span>Asana 標記為完成</p>
        <p className="hint">僅更新由這條規則匯入的原始任務。</p>
      </> : <p className="hint">這條規則只從 Asana 匯入任務。</p>}
    </section>

    <div className="actions">
      <span className="msg" role="status">{note ?? (sync.writing === 'atelier-asana-sync.saveRules' ? '正在儲存…' : justSaved && !dirty ? '已儲存' : dirty ? '有尚未儲存的變更' : '')}</span>
      <button type="button" className="as-btn" onClick={() => void runPreview()}><ScanSearch aria-hidden="true"/>預覽符合任務</button>
      <button type="button" className="as-btn primary" disabled={lock || (!dirty && !isNew)} aria-disabled={busy || undefined} onClick={() => void save()}>儲存規則</button>
    </div>

    {!isNew && <div className="delete">
      {confirmDelete ? <div className="confirm" role="alertdialog" aria-labelledby="as-delete">
        <strong id="as-delete">刪除「{title}」？</strong>
        <p className="hint">已匯入的任務會留在 Atelier，但這條規則不再匯入或回寫。</p>
        <div className="actions">
          <button type="button" className="as-btn" onClick={() => setConfirmDelete(false)}>取消</button>
          <button type="button" className="as-btn danger" disabled={lock} aria-disabled={busy || undefined} onClick={() => void remove()}>刪除規則</button>
        </div>
      </div> : <>
        <button type="button" className="as-link danger" onClick={() => setConfirmDelete(true)}>刪除規則</button>
        <p className="hint">已匯入的任務會留在 Atelier，但這條規則不再匯入或回寫。</p>
      </>}
    </div>}
  </div>
}

function OptionsError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <p className="as-error" role="alert">讀不到選項：{text} <button type="button" className="as-link" onClick={onRetry}>重試</button></p>
}

function previewStatus(status: string, section: string | null, owner?: string | null): string {
  if (status === 'linked') return '已匯入'
  if (status === 'higher') return owner ? `由上方規則「${owner}」處理` : '由上方規則處理'
  if (status === 'deferred') return '等上方規則確認'
  return section ?? '會匯入'
}

function PreviewCounts({ preview }: { preview: Preview }) {
  const { counts } = preview
  const parts = [
    counts.new && `${counts.new} 張會匯入`,
    counts.linked && `${counts.linked} 張已匯入`,
    counts.higher && `${counts.higher} 張由上方規則處理`,
    counts.deferred && `${counts.deferred} 張等上方規則確認`
  ].filter(Boolean)
  return parts.length ? <p className="hint">{parts.join('、')}</p> : null
}
