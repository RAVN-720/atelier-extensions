import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { Button, Pressable } from '../../../view-ui/Controls'
import { Switch } from '../../../view-ui/Switch'
import { List, ListItem } from '../../../view-ui/Layout'
import { Dialog } from '../../../view-ui/Overlay'
import { InlineName, PropertyBar, PropertySelect } from '../../../view-ui/Properties'
import { ArrowLeftRight, AtSign, Building2, Folder, FolderInput, ListChecks, ListFilter, ScanSearch, Users, Workflow } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Account, Choice, Options, Preview, Rule } from './contracts'
import { Picker } from './Picker'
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
    const scope = ['options', inputRef.current]
    setState(current => ({ ...current, error: null, loading: current.key !== key || !current.value }))
    void readConfirmed<Options>(scope).then(value => {
      if (value && ticket === sequence.current) {
        setState(current => current.key === key && current.value ? current : { key, value, error: null, loading: false })
      }
    })
    return trackRead(sync.read<Options>('options', inputRef.current), scope).then(
      value => {
        if (ticket !== sequence.current) return
        sequence.current++
        saveConfirmed(scope, value)
        setState({ key, value, error: null, loading: false })
      },
      error => {
        if (ticket !== sequence.current) return
        if (error?.definitive) setState(current => ({ ...current, error: message(error), loading: false }))
        else return true
      }
    )
  }, [sync.read, key])
  useEffect(() => {
    if (!enabled) return
    const scope = ['options', inputRef.current]
    let timer: ReturnType<typeof setTimeout>
    let disposed = false
    const refresh = () => { void load().then(retry => {
      if (retry && !disposed) timer = setTimeout(refresh, 5000)
    }) }
    refresh()
    return () => { disposed = true; sequence.current++; clearTimeout(timer); void trackRead(Promise.resolve(), scope) }
  }, [load, enabled])
  return { ...state, retry: load }
}

/** Selected ids the live list no longer offers stay visible, so they can be removed. */
function withSelected(choices: Choice[], ids: string[], labels: Record<string, string>, loading: boolean): Choice[] {
  const missing = ids.filter(id => !choices.some(choice => choice.id === id))
    .map(id => ({ id, name: labels[id] ?? uiText('未知'), detail: loading ? null : uiText('目前無法選用') }))
  return [...choices, ...missing]
}

export function Toggle({ label, on, onText, offText, disabled, onChange }: { label: string; on: boolean; onText: string; offText: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <span className="toggle">
    {on ? onText : offText}
    <Switch checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}/>
  </span>
}

export function RuleEditor({ sync, account, saved, draft, isNew, dirty, title, notice, onChange }: {
  sync: AsanaSync; account: Account; saved: Rule[]; draft: Rule; isNew: boolean; dirty: boolean; title: string; notice?: ReactNode
  onChange: (rule: Rule) => void
}) {
  useUiLocale()
  const [portal, setPortal] = useState<HTMLDivElement | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const [preview, setPreview] = useState<{ result: Preview | null; error: string | null; rules: Rule[]; index: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const busy = Boolean(sync.writing) || sync.uncertain
  const lock = sync.lockedLook || sync.uncertain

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
    Object.fromEntries(ids.map(id => [id, choices.find(choice => choice.id === id)?.name ?? fallback[id] ?? uiText('未知')]))

  const me = account?.email?.toLowerCase()
  const userChoices = withSelected(users.map(user => ({ id: user.gid, name: me && user.email?.toLowerCase() === me ? msg`${user.name}（我）` : user.name, detail: user.email })),
    draft.assigneeGids, draft.labels.assignees, asana.loading)
  const statusChoices = [{ id: ALL, name: uiText(ALL_LABEL) }, ...withSelected(sections.map(row => ({ id: row.gid, name: row.name })), draft.sectionGids, draft.labels.sections, asana.loading)]
  const workflowChoices = withSelected(workflows.map(row => ({ id: row.id, name: row.name })), draft.workflowIds, draft.labels.workflows, atelier.loading)
  const workflowNames = draft.workflowIds.map(id => workflowChoices.find(row => row.id === id)?.name ?? uiText('未知'))
  const unavailable = atelier.key === draft.atelierProjectId && !!atelier.value?.workflows &&
    draft.workflowIds.some(id => !workflows.some(row => row.id === id))
  const projectChoices = draft.projectGid && !projects.some(row => row.gid === draft.projectGid)
    ? [...projects, { gid: draft.projectGid, name: draft.labels.project ?? uiText('未知') }] : projects
  const atelierChoices = draft.atelierProjectId && !atelierProjects.some(row => row.id === draft.atelierProjectId)
    ? [...atelierProjects, { id: draft.atelierProjectId, name: draft.labels.atelierProject ?? uiText('未知') }] : atelierProjects

  // The host replaces the complete rule set. Renaming must never activate a pending policy change.
  const rename = (name: string) => {
    edit({ name })
    if (!isNew && !dirty && !busy) void sync.write('saveRules', { rules: withDraft(saved, { ...draft, name }) })
  }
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
    {notice}
    <div className="edit-head"><h2>{uiText("預覽：")}{title}</h2></div>
    <p className="example">{[title, assigneeText(draft), statusText(draft)].join(' · ')}</p>
    {preview.result ? <>
      <p className="preview-total" role="status">{preview.result.total} {uiText("張符合匯入條件")}</p>
      <PreviewCounts preview={preview.result}/>
      <List className="preview-list">
        {preview.result.tasks.map(task => <ListItem className="preview-item" key={task.gid} data-append-key={task.gid}>
          <span>{task.name || uiText('（沒有標題）')}{task.assignee && <small>{task.assignee}</small>}</span>
          <small>{previewStatus(task.status, task.section, task.owner)}</small>
        </ListItem>)}
      </List>
      {preview.result.total > preview.result.tasks.length && <p className="hint">{msg`列出前 ${preview.result.tasks.length} 張。`}</p>}
      <p className="hint">{msg`目的地為「${draft.labels.atelierProject ?? uiText('選取的專案')}」，${directionText(draft)}。`}</p>
    </> : preview.error
      ? <p className="as-error" role="alert">{uiText("預覽沒有完成：")}{preview.error}</p>
      : <LoadingSkeleton label={uiText("Asana 任務")}/>}
    <div className="actions">
      {preview.error && <Button onClick={() => void runPreview()}>{uiText("重試預覽")}</Button>}
      <Button variant="primary" onClick={() => setPreview(null)}>{uiText("返回規則")}</Button>
    </div>
  </div>

  const wide = workspaceWide(draft, saved)
  return <div className="editor" ref={setPortal}>
    {notice}
    <div className="edit-head">
      <h2 aria-label={isNew ? uiText('新增規則') : title}>
        <InlineName name={uiText("規則名稱")} value={isNew && !draft.name && !draft.labels.project ? uiText('新增規則') : title} onCommit={rename} maxLength={80} disabled={lock}/>
      </h2>
      <Toggle label={uiText("啟用這條規則")} on={draft.enabled} onText={uiText("已啟用")} offText={uiText("已暫停")} onChange={enabled => edit({ enabled })}/>
    </div>

    <section className="form-section" aria-labelledby="as-match">
      <h3 className="form-title" id="as-match"><ListFilter aria-hidden="true"/>{uiText("匯入條件")}</h3>
      <PropertyBar name={uiText("Asana 匯入條件")}>
        {workspaces.length > 1 && <PropertySelect name={uiText("Asana 工作區")} Icon={Building2} value={draft.workspaceGid}
          options={workspaces.map(row => ({ value: row.gid, label: row.name ?? uiText('工作區') }))}
          onChange={workspaceGid => edit({ workspaceGid, projectGid: null, assigneeGids: [], sectionGids: [], labels: { ...draft.labels, project: null, assignees: {}, sections: {} } })}/>}

        <PropertySelect name={uiText("Asana 專案")} Icon={Folder} value={draft.projectGid ?? ''} isDisabled={!draft.accountId} placeholder={uiText("Asana 專案")}
          options={[...(wide ? [{ value: '', label: uiText('整個工作區') }] : []), ...projectChoices.map(row => ({ value: row.gid, label: row.name }))]}
          onChange={projectGid => {
            const project = projectChoices.find(row => row.gid === projectGid)
            edit({ projectGid: projectGid || null, sectionGids: [], labels: { ...draft.labels, project: project?.name ?? null, sections: {} } })
          }}/>
        <Picker Icon={Users} portal={portal} disabled={!draft.workspaceGid} title={uiText("指派給")} note={uiText("任務指派給任一位選取的人即符合。")} choices={userChoices} selected={draft.assigneeGids}
          max={limits.assignees} loading={asana.loading} onApply={ids => {
            edit({ assigneeGids: ids, labels: { ...draft.labels, assignees: labelsFor(ids, users.map(user => ({ id: user.gid, name: user.name })), draft.labels.assignees) } })
          }}/>
        <Picker Icon={ListChecks} portal={portal} disabled={!draft.projectGid} title={uiText("Asana 狀態")} note={uiText("選取全部狀態，或指定一個以上的狀態。")} choices={statusChoices}
          selected={draft.statusMode === 'all' ? [ALL] : draft.sectionGids} max={limits.sections} exclusive={ALL} loading={asana.loading}
          onApply={ids => {
            if (ids.includes(ALL)) edit({ statusMode: 'all', sectionGids: [], labels: { ...draft.labels, sections: {} } })
            else edit({ statusMode: 'sections', sectionGids: ids, labels: { ...draft.labels, sections: labelsFor(ids, statusChoices, draft.labels.sections) } })
          }}/>
      </PropertyBar>
      {asana.error && <OptionsError text={asana.error} onRetry={asana.retry}/>}
    </section>

    <section className="form-section" aria-labelledby="as-target">
      <h3 className="form-title" id="as-target"><Workflow aria-hidden="true"/>{uiText("在 Atelier 建立任務")}</h3>
      <PropertyBar name={uiText("Atelier 任務")}>
        <PropertySelect name={uiText("Atelier 專案")} Icon={FolderInput} value={draft.atelierProjectId} placeholder={uiText("Atelier 專案")}
          options={atelierChoices.map(row => ({ value: row.id, label: row.name }))}
          onChange={atelierProjectId => {
            const project = atelierChoices.find(row => row.id === atelierProjectId)
            edit({ atelierProjectId, workflowIds: [], labels: { ...draft.labels, atelierProject: project?.name ?? null, workflows: {} } })
          }}/>
        <Picker Icon={Workflow} portal={portal} disabled={!draft.atelierProjectId} title={uiText("工作流程")} note={uiText("選一個就直接使用。選多個時，Jev 會為每張任務選一個。可選流程的第一步由 Codex 或 Claude 執行。")}
          choices={workflowChoices} selected={draft.workflowIds} max={limits.workflows} loading={atelier.loading}
          onApply={ids => {
            edit({ workflowIds: ids, labels: { ...draft.labels, workflows: labelsFor(ids, workflowChoices, draft.labels.workflows) } })
          }}/>
      </PropertyBar>
      {atelier.error && <OptionsError text={atelier.error} onRetry={atelier.retry}/>}
      {draft.atelierProjectId && <p className="hint">{unavailable ? uiText('請取消勾選無法使用的流程，並選擇至少一個可用流程。') : routeText(workflowNames)}</p>}
    </section>

    {(sync.data?.supported.mentions || draft.mentions) && <section className="form-section" aria-labelledby="as-mentions">
      <div className="as-split">
        <h3 className="form-title" id="as-mentions"><AtSign aria-hidden="true"/>{uiText("tag 我的留言")}</h3>
        <Toggle label={uiText("處理 tag 我的留言")} on={draft.mentions === true} onText={uiText("已開啟")} offText={uiText("已關閉")} onChange={mentions => edit({ mentions })}/>
      </div>
      {draft.mentions && <p className="hint">{uiText("包含別人負責的 Asana 任務。已有對應的 Atelier 任務就合併進去，沒有就開新任務；你回覆過的留言不處理，別人的任務也不會標記完成。")}</p>}
    </section>}

    <section className="form-section" aria-labelledby="as-writeback">
      <div className="as-split">
        <h3 className="form-title" id="as-writeback"><ArrowLeftRight aria-hidden="true"/>{uiText("回寫 Asana")}</h3>
        <Toggle label={uiText("回寫 Asana")} on={draft.writeback} onText={uiText("已開啟")} offText={uiText("已關閉")} onChange={writeback => edit({ writeback })}/>
      </div>
      {draft.writeback ? <>
        <p className="map"><strong>{uiText("Atelier 任務完成")}</strong><span aria-hidden="true">→</span>{uiText("Asana 標記為完成")}</p>
        <p className="hint">{uiText("僅更新由這條規則匯入的原始任務。")}</p>
      </> : <p className="hint">{uiText("這條規則只從 Asana 匯入任務。")}</p>}
    </section>

    <div className="actions">
      <span className="msg" role="status">{note ?? (sync.writing === 'atelier-asana-sync.saveRules' ? uiText('正在儲存…') : justSaved && !dirty ? uiText('已儲存') : dirty ? uiText('有尚未儲存的變更') : '')}</span>
      <Button onClick={() => void runPreview()}><ScanSearch size={16} aria-hidden="true"/>{uiText("預覽符合任務")}</Button>
      <Button variant="primary" disabled={lock || (!dirty && !isNew)} aria-disabled={busy || undefined} onClick={() => void save()}>{uiText("儲存規則")}</Button>
    </div>

    {!isNew && <div className="delete">
      {confirmDelete ? <Dialog onEscape={() => setConfirmDelete(false)} className="confirm" role="alertdialog" aria-labelledby="as-delete">
        <strong id="as-delete">{msg`刪除「${title}」？`}</strong>
        <p className="hint">{uiText("已匯入的任務會留在 Atelier，但這條規則不再匯入或回寫。")}</p>
        <div className="actions">
          <Button onClick={() => setConfirmDelete(false)}>{uiText("取消")}</Button>
          <Button variant="danger" disabled={lock} aria-disabled={busy || undefined} onClick={() => void remove()}>{uiText("刪除規則")}</Button>
        </div>
      </Dialog> : <>
        <p className="hint">{uiText("已匯入的任務會留在 Atelier，但這條規則不再匯入或回寫。")}</p>
        <Button className="delete-rule" onClick={() => setConfirmDelete(true)}>{uiText("刪除規則")}</Button>
      </>}
    </div>}
  </div>
}

function OptionsError({ text, onRetry }: { text: string; onRetry: () => void }) {
  useUiLocale()
  return <p className="as-error" role="alert">{uiText("讀不到選項：")}{text} <Pressable type="button" className="as-link" onClick={onRetry}>{uiText("重試")}</Pressable></p>
}

function previewStatus(status: string, section: string | null, owner?: string | null): string {
  if (status === 'linked') return uiText('已匯入')
  if (status === 'higher') return owner ? msg`由上方規則「${owner}」處理` : uiText('由上方規則處理')
  if (status === 'deferred') return uiText('等上方規則確認')
  return section ?? uiText('會匯入')
}

function PreviewCounts({ preview }: { preview: Preview }) {
  useUiLocale()
  const { counts } = preview
  const parts = [
    counts.new && msg`${counts.new} 張會匯入`,
    counts.linked && msg`${counts.linked} 張已匯入`,
    counts.higher && msg`${counts.higher} 張由上方規則處理`,
    counts.deferred && msg`${counts.deferred} 張等上方規則確認`
  ].filter(Boolean)
  return parts.length ? <p className="hint">{parts.join('、')}</p> : null
}
