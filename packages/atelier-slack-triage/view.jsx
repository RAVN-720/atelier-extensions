import viewCatalog from './messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronRight } from 'lucide-react'
import { Button, Input, Pressable } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, syncTime, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { SettingsSection } from '../../view-ui/Settings'
import { SettingRow } from '../../view-ui/Layout'
import { Switch } from '../../view-ui/Switch'

const call = (method, input) => globalThis.atelierView.call('atelier-slack-triage.' + method, input)
const moved = '之後的新訊息會進入新專案，進行中的工作留在原專案。'
const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || id
const stateOf = (route) => (!route ? '' : route.held ? uiText('待重新啟用') : route.enabled ? uiText('接收中') : uiText('已暫停'))

function domainOf(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && /^[a-z0-9-]+[.]slack[.]com$/.test(parsed.hostname) ? parsed.hostname : ''
  } catch {
    return ''
  }
}
const accountOf = (data) => (data.connection?.teamId ? data.connection : data.dmConnection || {})

/** One token of a connection and the vault item it comes from. */
function Token({ field, title, data, run, report, busy, fallback }) {
  useUiLocale()
  const item = data.credentials[field]
  const optional = field === 'dm' ? !!data.connection.teamId : field !== 'user'
  const label = !item ? fallback : item.saved ? uiText('先前儲存的權杖') : item.missing ? uiText('保管庫項目已刪除') : credentialLabel(item)
  return (
    <div data-part="credential">
      <span>
        {title}
        {label && <strong>{label}</strong>}
      </span>
      {item && optional && (
        <Button disabled={busy} onClick={() => run('connect', { field, credential: null })}>
          {uiText("移除")}
        </Button>
      )}
      <CredentialButton
        title={msg`選擇${title}`}
        disabled={busy || (field === 'app' && !data.connection.teamId)}
        onError={report}
        onPick={(picked) => run('connect', { field, credential: picked.id })}
      >
        {item ? uiText('更換') : uiText('選擇')}
      </CredentialButton>
    </div>
  )
}

function ChannelPicker({ data, channel, onChange }) {
  const [pages, setPages] = useState({})
  const [kind, select] = useState('public')
  const [reading, setReading] = useState(false)
  const [failed, setFailed] = useState(false)
  const page = pages[kind]
  async function load(nextKind, cursor = '') {
    if (reading) return
    select(nextKind)
    setReading(true)
    setFailed(false)
    try {
      const result = await call('channels', { slot: data.id, privateChannels: nextKind === 'private', cursor })
      const options = [...(cursor ? pages[nextKind].options : []), ...result.options]
      setPages({ ...pages, [nextKind]: { options: [...new Map(options.map(row => [row.id, row])).values()], cursor: result.cursor } })
    } catch {
      setFailed(true)
    } finally {
      setReading(false)
    }
  }
  return <>
    <footer>
      <Button disabled={reading} onClick={() => load('public')}>{uiText('公開頻道')}</Button>
      <Button disabled={reading} onClick={() => load('private')}>{uiText('私人頻道')}</Button>
      {page?.cursor && <Button disabled={reading} onClick={() => load(kind, page.cursor)}>{uiText('載入更多')}</Button>}
    </footer>
    {reading && <small role="status">{uiText('正在讀取頻道…')}</small>}
    {failed && <small role="alert">{uiText('無法讀取頻道，請確認權杖權限或輸入頻道 ID。')}</small>}
    {page && <SelectField label={uiText('選擇頻道')} placeholder={uiText('選擇頻道')}
      value={page.options.some(row => row.id === channel) ? channel : ''} onChange={onChange}
      options={page.options.map(row => ({ value: row.id, label: '# ' + row.name, disabled: data.routes.some(r => r.channel === row.id) }))} />}
    <label>{uiText('Slack 頻道 ID')}
      <Input value={channel} onChange={e => onChange(e.target.value.trim().toUpperCase())} />
    </label>
  </>
}

function Route({ kind, route, data, run, busy }) {
  useUiLocale()
  const initialProject = route?.projectId || (kind === 'channel' ? '' : data.pinnedProjectId || '')
  const [removing, confirm] = useState(false)
  const [channel, setChannel] = useState(route?.channel || '')
  const [projectId, setProject] = useState(initialProject)
  const [workflowId, setWorkflow] = useState(route?.workflowId || '')
  const [days, setDays] = useState(String(route?.days ?? 30))
  const [groups, setGroups] = useState(route ? !!route.groups : true)
  const project = data.projects.find((p) => p.id === projectId)
  const key = kind === 'mention' ? '*' : kind === 'dm' ? 'dm' : channel.trim()
  const count = Number(days)
  const changed =
    projectId !== initialProject ||
    workflowId !== (route?.workflowId || '') ||
    (kind === 'mention' && (count !== (route?.days ?? 30) || groups !== !!route?.groups))
  const duplicate = kind === 'channel' && !route && data.routes.some(r => r.channel === key)
  const ready =
    !duplicate &&
    !!project &&
    (kind !== 'mention' || (Number.isInteger(count) && count >= 1 && count <= 365)) &&
    (kind !== 'channel' || /^[CG][A-Z0-9]{5,24}$/.test(key)) &&
    (kind !== 'dm' || !!data.dmConnection?.teamId)
  const input = (enabled) => ({
    channel: key,
    ...(kind !== 'channel' ? { independent: true } : !route ? { create: true } : {}),
    projectId,
    enabled,
    ...(kind !== 'dm' && { workflowId }),
    ...(kind === 'mention' && { days: count, groups }),
  })
  return (
    <>
      {kind === 'channel' && !route && <ChannelPicker data={data} channel={channel} onChange={setChannel} />}
      {duplicate && <small role="alert">{uiText('這個頻道已有同步規則。')}</small>}
      <SelectField
        label={uiText("專案")}
        placeholder={uiText("選擇專案")}
        value={projectId}
        onChange={(value) => (setProject(value), setWorkflow(''))}
        options={data.projects.map((p) => ({ value: p.id, label: p.name }))}
      />
      {kind !== 'dm' && (
        <SelectField
          label={uiText("新任務的工作流程")}
          value={workflowId}
          onChange={setWorkflow}
          options={[{ value: '', label: uiText("預設") }, ...(project?.workflows || []).map((w) => ({ value: w.id, label: w.name }))]}
        />
      )}
      {kind === 'mention' && (
        <>
          <label>
            {uiText("找回幾天內參與過的討論串")}
            <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <SettingRow label={uiText("包含標註我所在的 Slack 群組")}>
            <Switch checked={groups} aria-label={uiText("包含標註我所在的 Slack 群組")} onClick={() => setGroups(!groups)} />
          </SettingRow>
        </>
      )}
      {route?.enabled && projectId !== route.projectId && <small role="status">{uiText(moved)}</small>}
      <footer>
        {(!route?.enabled || changed) && (
          <Button variant="primary" disabled={busy || !ready} onClick={() => run('route', input(true))}>
            {route?.enabled ? uiText('儲存') : route?.held ? uiText('重新啟用') : uiText('啟用')}
          </Button>
        )}
        {route?.enabled && (
          <Button
            disabled={busy}
            onClick={() => run('route', { ...input(false), projectId: route.projectId, workflowId: route.workflowId })}
          >
            {uiText("暫停")}
          </Button>
        )}
      </footer>
      {route && kind === 'channel' && (
        <div data-part="rule-remove">
          <Button variant={removing ? 'danger' : 'secondary'} disabled={busy} onBlur={() => confirm(false)}
            onClick={() => removing
              ? run('route', { channel: route.channel, projectId: route.projectId, enabled: false, remove: true })
              : confirm(true)}>
            {removing ? uiText('確認移除') : uiText('移除頻道')}
          </Button>
          <small role={removing ? 'status' : undefined}>{uiText('移除後停止接收此頻道，既有任務會保留。')}</small>
        </div>
      )}
    </>
  )
}

const nameOf = (data) => {
  const account = accountOf(data)
  return [domainOf(account.url) || account.teamId || 'Slack', account.userId].filter(Boolean).join(' · ')
}
const receivingOf = (data) => data.routes.some((r) => r.enabled)
/** The list row: where mentions and private messages go, and anything that needs the person. */
function rowOf(data) {
  const { sync, routes } = data
  const projects = [...new Set(routes.map(r => projectName(data.projects, r.projectId)))]
  const held = routes.some((r) => r.held)
  return {
    id: data.id,
    name: nameOf(data),
    state: data.blocked
      ? uiText('已停止同步')
      : sync.connected
        ? uiText('即時接收')
        : receivingOf(data)
          ? uiText('接收中')
          : held
            ? uiText('待重新啟用')
            : routes.length
              ? uiText('已暫停')
              : uiText('已連線'),
    attention: data.blocked || (held && !receivingOf(data)),
    project: projects.length > 1 ? msg`${routes.length} 個來源 · ${projects.length} 個專案` : projects[0],
    synced: sync.lastSync,
    error: sync.error || '',
  }
}

function Connection({ data, run, report, busy, back, notice }) {
  useUiLocale()
  // The channel whose rule is open, or 'new' for the one being added.
  const [editing, edit] = useState(null)
  const { sync, connection } = data
  const locked = busy || data.blocked
  const props = { data, run, busy: locked }
  const mention = data.routes.find((r) => r.channel === '*')
  const dm = data.routes.find((r) => r.channel === 'dm')
  const channels = data.routes.filter((r) => r.channel !== '*' && r.channel !== 'dm')
  const channel = channels.find((r) => r.channel === editing)
  const adding = editing === 'new'
  const row = rowOf(data)
  const receiving = receivingOf(data)
  const gap = receiving && typeof sync.gap === 'string' && sync.gap
  return (
    <ConnectionDetail
      title="Slack"
      name={row.name}
      state={row.state}
      attention={row.attention}
      onBack={back}
      alerts={
        <>
          {notice}
          {(sync.error || gap || sync.retryAt > Date.now()) && (
            <div role="alert">
              {sync.error && <p>{sync.error}</p>}
              {gap && <p>{gap}</p>}
              {sync.retryAt > Date.now() && <p>{uiText("下次重試")} {syncTime(sync.retryAt)}</p>}
            </div>
          )}
        </>
      }
      remove={
        <RemoveConnection
          disabled={busy}
          onRemove={() => run('disconnect', {})}
          note={uiText("停止同步，並清除這個帳號的同步紀錄與設定，無法復原。已開的任務和保管庫項目會保留。")}
        />
      }
    >
      {!data.conflict && (
        <>
          <SettingsSection
            title={uiText('帳號設定')}
            action={
              <Button disabled={locked || !receiving} onClick={() => run('sync', {})}>
                {uiText('立即同步')}
              </Button>
            }
          >
            {!!sync.lastSync && <small>{msg`上次同步 ${syncTime(sync.lastSync)}`}</small>}
            <Token data={data} run={run} report={report} busy={busy} field="user" title={uiText("Slack 使用者權杖")} />
            <Token data={data} run={run} report={report} busy={busy} field="app" title={uiText("即時接收權杖（Socket Mode）")} />
          </SettingsSection>
          <SettingsSection data-kind="mention" title={uiText('標註我')} action={mention && <small>{stateOf(mention)}</small>}>
            {connection.teamId ? (
              <Route key={JSON.stringify(mention)} kind="mention" route={mention} {...props} />
            ) : (
              <p>{uiText("請先選擇 Slack 使用者權杖。")}</p>
            )}
          </SettingsSection>
          <SettingsSection data-kind="dm" title={uiText('私訊')} action={dm && <small>{stateOf(dm)}</small>}>
            <Token data={data} run={run} report={report} busy={busy} field="dm" title={uiText("私訊專用權杖")} fallback={uiText("沿用 Slack 使用者權杖")} />
            <Route key={JSON.stringify(dm)} kind="dm" route={dm} {...props} />
          </SettingsSection>
          <SettingsSection
            data-kind="channel"
            title={channel ? '# ' + channel.channel : uiText('頻道')}
            action={channel || adding ? (
              <>
                {channel && <small>{stateOf(channel)}</small>}
                <Button onClick={() => edit(null)}>{channel ? uiText('所有頻道') : uiText('取消')}</Button>
              </>
            ) : connection.teamId && (
              <Button disabled={locked} onClick={() => edit('new')}>{uiText('新增頻道')}</Button>
            )}
          >
            {adding && (
              <Route kind="channel" {...props} run={(method, input) => run(method, input, () => edit(null))} />
            )}
            {channel && <Route key={JSON.stringify(channel)} kind="channel" route={channel} {...props} />}
            {!channel && !adding && channels.length > 0 && (
              <ul role="list">
                {channels.map((route) => (
                  <li key={route.channel}>
                    <Pressable data-part="connection-row" data-id={route.channel} onClick={() => edit(route.channel)}>
                      <span data-part="connection-row-text">
                        <strong># {route.channel}</strong>
                        <small>{projectName(data.projects, route.projectId)}</small>
                      </span>
                      <small data-part="connection-state">{stateOf(route)}</small>
                      <ChevronRight size={18} aria-hidden="true" />
                    </Pressable>
                  </li>
                ))}
              </ul>
            )}
          </SettingsSection>
        </>
      )}
    </ConnectionDetail>
  )
}

function App() {
  useUiLocale()
  const [data, show] = useState(null)
  const [warning, warn] = useState('')
  const [notice, report] = useState('')
  const [busy, lock] = useState(false)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  const refresh = useRef(() => {})
  const writing = useRef(false)
  useEffect(() => {
    let active = false,
      reading = false,
      pending = false,
      failures = 0,
      closed = false,
      last = ''
    const read = async () => {
      if (!active || closed) return
      if (reading) {
        pending = true
        return
      }
      reading = true
      try {
        const value = await call('list', {})
        if (closed) return
        failures = 0
        warn('')
        const text = JSON.stringify(value)
        if (text !== last) {
          last = text
          show(value)
        }
      } catch {
        // Offline means repeated failure, not one slow read.
        if (!closed && (!last || ++failures >= 2)) warn(uiText('目前無法讀取 Slack 同步設定。'))
      } finally {
        reading = false
        if (pending) {
          pending = false
          read()
        }
      }
    }
    refresh.current = read
    const off = globalThis.atelierView.onState((state) => {
      const opened = state.active && !active
      active = state.active
      if (opened) read()
    })
    const timer = setInterval(read, 15000)
    return () => {
      closed = true
      off?.()
      clearInterval(timer)
    }
  }, [])
  async function run(method, input, after) {
    if (writing.current) return
    writing.current = true
    // The page stays readable while a write is under way; it locks only once the write takes a while.
    const timer = setTimeout(() => lock(true), 1000)
    try {
      await call(method, input)
      report('')
      after?.()
    } catch (e) {
      report(e?.message ? uiText(e.message) : uiText('操作未完成，請稍後再試。'))
    } finally {
      clearTimeout(timer)
      writing.current = false
      lock(false)
      refresh.current()
    }
  }
  if (!data) return warning ? <p role="alert">{warning}</p> : <LoadingSkeleton label="Slack" />
  const alert = (warning || notice) && <p role="alert">{warning || notice}</p>
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
        data={current}
        run={(method, input, after) => run(method, { ...input, slot: current.id }, after)}
        report={report}
        busy={busy}
        back={nav.back}
        notice={alert}
      />
    )
  return (
    <ConnectionList
      title="Slack"
      rows={data.connections.map(rowOf)}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <CredentialButton
          title={uiText("選擇 Slack 使用者權杖")}
          variant="primary"
          disabled={busy}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={report}
        >
          {uiText("選擇 Slack 使用者權杖")}
        </CredentialButton>
      }
    >
      {alert}
    </ConnectionList>
  )
}

createRoot(document.getElementById('root')).render(<App />)
