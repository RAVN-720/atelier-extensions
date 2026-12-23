import { useState, useRef, useId } from 'react'
import { ChevronRight } from 'lucide-react'
import { syncTime } from './Connections'
import { Button, Checkbox, Pressable, Input } from './Controls'
import { SelectField } from './SelectField'
import { SettingsSection } from './Settings'
import { messages, useLocale } from './i18n'
import './comment-rules.css'

const { t, msg } = messages({
  '同步規則': 'Sync rules',
  '新增同步規則': 'Add sync rule',
  '尚未新增同步規則。': 'No sync rules yet.',
  '{0} 條同步規則': 'Sync rules: {0}',
  '來源': 'Source',
  '規則名稱（選填）': 'Rule name (optional)',
  '指定頁面': 'Specific page',
  '我建立的所有頁面': 'All pages I created',
  'Notion 頁面連結或識別碼': 'Notion page link or ID',
  '請選擇由這個帳號建立的頁面。': 'Choose a page created by this account.',
  '指定簡報': 'Specific presentation',
  '專案監看的簡報': 'Presentations watched by the project',
  'Google 簡報連結或識別碼': 'Google Slides link or ID',
  '我擁有的簡報': 'Presentations I own',
  '提及我、指派給我或我參與的討論': 'Threads I’m mentioned in, assigned to, or participating in',
  '指定來源會優先套用這條規則，暫停後也不會改用其他規則。': 'This rule takes precedence for this source, even while paused.',
  '只同步啟用後的留言。': 'Only comments posted after enabling sync are included.',
  '專案': 'Project',
  '選擇專案': 'Select a project',
  '新任務的工作流程': 'Workflow for new tasks',
  '預設': 'Default',
  '已刪除': 'Deleted',
  '已暫停': 'Paused',
  '同步中': 'Syncing',
  '上次同步 {0}': 'Last sync {0}',
  '上次同步 {0} · {1} 頁 · 收到 {2} 則留言': 'Last sync {0} · Pages {1} · Comments {2}',
  '上次同步 {0} · 檢查 {1} 份簡報，收到 {2} 則留言': 'Last sync {0} · Presentations checked {1} · Comments received {2}',
  '部分來源讀取失敗，會自動重試。': 'Some sources could not be read. Retrying automatically.',
  '取消': 'Cancel',
  '儲存': 'Save',
  '啟用同步': 'Enable sync',
  '暫停同步': 'Pause sync',
  '立即同步': 'Sync now',
  '同步中…': 'Syncing…',
  '移除規則': 'Remove rule',
  '確認移除規則': 'Confirm removal',
  '移除後無法復原，已建立的任務會保留。符合其他規則的來源會改用該規則。': 'Removal cannot be undone. Existing tasks remain. Other matching rules will apply to this source.',
})

export const ruleCount = data => msg`${data.rules.length} 條同步規則`

function ruleError(status, uiText) {
  if (status?.error) return uiText(status.error)
  if (status?.failures || status?.discoveryError) return t('部分來源讀取失敗，會自動重試。')
}

export function CommentRules({ data, projects, run, disabled, notion = false, uiText }) {
  useLocale()
  const [selected, select] = useState(null)
  const rules = data.rules || []
  const adding = selected === '+'
  const chosen = rules.find(r => r.id === selected)
  const broad = notion ? t('我建立的所有頁面') : t('專案監看的簡報')
  const source = notion ? 'pageId' : 'fileId'
  if (adding || chosen) return (
    <Editor key={selected} account={data} rule={chosen} projects={projects} notion={notion}
      broad={broad} source={source} disabled={disabled} run={run} close={() => select(null)} uiText={uiText} />
  )
  return (
    <SettingsSection title={t('同步規則')} action={
      <Button variant={rules.length ? 'secondary' : 'primary'} disabled={disabled} onClick={() => select('+')}>{t('新增同步規則')}</Button>
    }>
      {!rules.length ? <small>{t('尚未新增同步規則。')}</small> : (
        <ul role="list" data-part="comment-rules">
          {rules.map(rule => {
            const error = ruleError(rule.status, uiText)
            return (
              <li key={rule.id}>
                <Pressable data-part="connection-row" data-id={rule.id} onClick={() => select(rule.id)}>
                  <span data-part="connection-row-text">
                    <strong>{rule.label || rule.status?.title || rule[source] || broad}</strong>
                    <small>{[projects.find(p => p.id === rule.projectId)?.name || t('已刪除'),
                      rule.status?.at && msg`上次同步 ${syncTime(rule.status.at)}`].filter(Boolean).join(' · ')}</small>
                    {error && <small data-tone="error">{error}</small>}
                  </span>
                  <small data-part="connection-state">{rule.enabled ? t('同步中') : t('已暫停')}</small>
                  <ChevronRight size={18} aria-hidden="true" />
                </Pressable>
              </li>
            )
          })}
        </ul>
      )}
    </SettingsSection>
  )
}

function Editor({ account, rule, projects, notion, broad, source, disabled, run, close, uiText }) {
  useLocale()
  const { id } = account
  const status = rule?.status
  const error = ruleError(status, uiText)
  const [label, setLabel] = useState(rule?.label || '')
  const [exact, setExact] = useState(rule ? !!rule[source] : true)
  const [address, setAddress] = useState(rule?.[source] || '')
  const [owned, setOwned] = useState(!!rule?.owned)
  const [personal, setPersonal] = useState(!!rule?.personal)
  const [projectId, setProject] = useState(rule?.projectId || account.credential?.projectId || account.projectId || '')
  const [workflowId, setWorkflow] = useState(rule?.workflowId || '')
  const [confirm, setConfirm] = useState(false)
  const note = useId()
  const project = projects.find(p => p.id === projectId)
  const ref = { id, rule: rule?.id ?? null }
  const config = { ...ref, projectId, label, [source]: exact ? address.trim() : null,
    ...(notion ? { workflowId } : { owned: !exact && owned, personal: !exact && personal }) }
  const complete = project && (!exact || !!address.trim()) && (!workflowId || project.workflows.some(w => w.id === workflowId))
  const changed = !rule || Object.entries(config).some(([key, value]) => !['id', 'rule'].includes(key) && (value || null) !== (rule[key] || null))
  const current = useRef()
  current.current = JSON.stringify(config)
  async function save(change) {
    const before = current.current
    const result = await run('configure', change)
    if (result && current.current === before) close()
  }
  return (
    <SettingsSection title={rule ? t('同步規則') : t('新增同步規則')}
      action={<Button onClick={close}>{t('取消')}</Button>}>
      {error && <p role="alert">{error}</p>}
      {status?.at && <small>{notion
        ? msg`上次同步 ${syncTime(status.at)} · ${status.pages} 頁 · 收到 ${status.delivered} 則留言`
        : msg`上次同步 ${syncTime(status.at)} · 檢查 ${status.scanned} 份簡報，收到 ${status.delivered} 則留言`}</small>}
      <SelectField name="source" label={t('來源')} value={exact ? 'exact' : 'broad'} onChange={value => setExact(value === 'exact')}
        options={[{ value: 'exact', label: notion ? t('指定頁面') : t('指定簡報') }, { value: 'broad', label: broad }]} />
      {exact ? <>
        <label>
          {notion ? t('Notion 頁面連結或識別碼') : t('Google 簡報連結或識別碼')}
          <Input name={source} autoComplete="off" spellCheck={false} value={address} onChange={e => setAddress(e.target.value)} />
        </label>
        {notion && <small>{t('請選擇由這個帳號建立的頁面。')}</small>}
        {account.rules.some(r => r.id !== rule?.id && !r[source]) && <small>{t('指定來源會優先套用這條規則，暫停後也不會改用其他規則。')}</small>}
      </> : !notion && <>
        <label><Checkbox name="owned" checked={owned} onChange={e => setOwned(e.target.checked)} />{t('我擁有的簡報')}</label>
        <label><Checkbox name="personal" checked={personal} onChange={e => setPersonal(e.target.checked)} />{t('提及我、指派給我或我參與的討論')}</label>
      </>}
      <SelectField name="projectId" label={t('專案')} placeholder={t('選擇專案')} value={projectId}
        onChange={value => { setProject(value); setWorkflow('') }}
        options={[...(projectId && !project ? [{ value: projectId, label: t('已刪除'), disabled: true }] : []),
          ...projects.map(p => ({ value: p.id, label: p.name }))]} />
      {notion && <SelectField name="workflowId" label={t('新任務的工作流程')} value={workflowId}
        onChange={setWorkflow} options={[{ value: '', label: t('預設') },
          ...(project?.workflows || []).map(w => ({ value: w.id, label: w.name }))]} />}
      <label>
        {t('規則名稱（選填）')}
        <Input maxLength={120} name="label" value={label} onChange={e => setLabel(e.target.value)} />
      </label>
      {!notion && !rule?.enabled && <small>{t('只同步啟用後的留言。')}</small>}
      <footer>
        {(!rule?.enabled || changed) && (
          <Button variant="primary" disabled={disabled || !complete} onClick={() => save({ ...config, enabled: true })}>
            {rule?.enabled ? t('儲存') : t('啟用同步')}
          </Button>
        )}
        {rule?.enabled && <>
          <Button disabled={disabled || rule.busy || changed} onClick={() => run('sync', ref)}>
            {rule.busy ? t('同步中…') : t('立即同步')}
          </Button>
          <Button disabled={disabled || changed} onClick={() => save({ ...ref, enabled: false })}>{t('暫停同步')}</Button>
        </>}
      </footer>
      {rule && <footer data-part="connection-remove">
        <Button aria-describedby={note} disabled={disabled} onBlur={() => setConfirm(false)}
          variant={confirm ? 'danger' : 'secondary'}
          onClick={() => confirm ? save({ ...ref, remove: true }) : setConfirm(true)}>
          {confirm ? t('確認移除規則') : t('移除規則')}
        </Button>
        <small id={note} role={confirm ? 'status' : undefined}>{t('移除後無法復原，已建立的任務會保留。符合其他規則的來源會改用該規則。')}</small>
      </footer>}
    </SettingsSection>
  )
}
