import { useConnectionRead } from '../../view-ui/connection-read'
import { CommentRules, ruleCount } from '../../view-ui/CommentRules'
import viewCatalog from './messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionDetail, ConnectionList, RemoveConnection } from '../../view-ui/Connections'
import { useInboxConnectionNav } from '../../view-ui/useInboxConnectionNav'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SettingsSection } from '../../view-ui/Settings'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-notion-sync.' + op, input)
const pickTitle = '選擇 Notion 權杖'

const titleOf = (data) => [data.name, data.workspace].filter(Boolean).join(' · ') || 'Notion'
function rowOf(data) {
  const { status } = data
  return {
    id: data.id,
    name: titleOf(data),
    state: data.enabled ? uiText('同步中') : uiText('已暫停'),
    project: data.rules?.length ? ruleCount(data) : '',
    synced: status?.at,
    error:
      (status?.error && uiText(status.error)) ||
      (!data.credential ? uiText('保管庫項目已刪除') : '') ||
      (status?.failures > 0 ? status.failures + uiText(' 頁讀取失敗，會自動重試。') : ''),
  }
}

function Connection({ data, projects, disabled, run, onError, back, notice }) {
  useUiLocale()
  const { id, enabled, credential } = data
  return (
    <ConnectionDetail
      title="Notion"
      name={titleOf(data)}
      state={enabled ? uiText('同步中') : uiText('已暫停')}
      onBack={back}
      alerts={
        <>
          {notice}
          {!data.credential && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={uiText("停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。")}
        />
      }
    >
      <SettingsSection title={uiText('帳號設定')}>
        <div data-part="credential">
          <span>
            {uiText("保管庫項目")}
            <strong>{credentialLabel(credential) || uiText('已刪除')}</strong>
          </span>
          <CredentialButton
            title={uiText(pickTitle)}
            disabled={disabled}
            onPick={(item) => run('connect', { id, credential: item.id })}
            onError={onError}
          >
            {uiText("更換")}
          </CredentialButton>
        </div>
      </SettingsSection>
      <CommentRules notion data={data} projects={projects} disabled={disabled} run={run} uiText={uiText} />
    </ConnectionDetail>
  )
}

function App() {
  useUiLocale()
  const [data, load] = useConnectionRead(() => call('list'))
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const writing = useRef(false)
  const nav = useInboxConnectionNav(data ? data.connections.map((c) => c.id) : [])
  async function run(op, input) {
    if (writing.current) return
    writing.current = true
    const timer = setTimeout(() => setPending(true), 1000)
    setError('')
    try {
      const result = await call(op, input)
      await load()
      return result
    } catch (e) {
      setError(uiText(e.message || '請檢查連線。'))
    } finally {
      clearTimeout(timer)
      writing.current = false
      setPending(false)
    }
  }
  const notice = error && <p role="alert">{error}</p>
  if (!data) return <LoadingSkeleton label="Notion" />
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
        data={current}
        projects={data.projects}
        disabled={pending}
        run={run}
        onError={setError}
        back={nav.back}
        notice={notice}
      />
    )
  return (
    <ConnectionList
      title="Notion"
      rows={data.connections.map(rowOf)}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <CredentialButton
          title={uiText(pickTitle)}
          variant="primary"
          disabled={pending}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={setError}
        >
          {pending ? uiText('連線中…') : uiText(pickTitle)}
        </CredentialButton>
      }
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
