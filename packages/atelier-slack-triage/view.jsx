import { Review } from '../../service/Review'
import { getLocale, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox, Input } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (method, input) => globalThis.atelierView.call('atelier-slack-triage.' + method, input)
const time = (value) =>
  value
    ? new Date(value).toLocaleString(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    : ''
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
    <div data-part="token">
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
        title={uiText('選擇') + title}
        disabled={busy || (field === 'app' && !data.connection.teamId)}
        onError={report}
        onPick={(picked) => run('connect', { field, credential: picked.id })}
      >
        {item ? uiText('更換') : uiText('選擇')}
      </CredentialButton>
    </div>
  )
}

/**
 * Where one route sends its messages. Mentions and private messages share one project: the package
 * moves the other one with it.
 */
function Route({ kind, route, data, run, busy }) {
  useUiLocale()
  const initialProject = route?.projectId || (kind === 'channel' ? '' : data.pinnedProjectId || '')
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
  const ready =
    !!project &&
    (kind !== 'mention' || (Number.isInteger(count) && count >= 1 && count <= 365)) &&
    (kind !== 'channel' || /^[CG][A-Z0-9]{5,24}$/.test(key)) &&
    (kind !== 'dm' || !!data.dmConnection?.teamId)
  const input = (enabled) => ({
    channel: key,
    projectId,
    enabled,
    ...(kind !== 'dm' && { workflowId }),
    ...(kind === 'mention' && { days: count, groups }),
  })
  return (
    <div data-part="route" data-kind={kind}>
      {kind === 'channel' && !route && (
        <label>
          {uiText("Slack 頻道 ID")}
          <Input value={channel} onChange={(e) => setChannel(e.target.value.toUpperCase())} />
        </label>
      )}
      <label>
        {uiText("專案")}
        <select value={projectId} onChange={(e) => (setProject(e.target.value), setWorkflow(''))}>
          <option value="" disabled>
            {uiText("選擇專案")}
          </option>
          {data.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {kind !== 'dm' && (
        <label>
          {uiText("新任務的工作流程")}
          <select value={workflowId} onChange={(e) => setWorkflow(e.target.value)}>
            <option value="">{uiText("預設")}</option>
            {(project?.workflows || []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === 'mention' && (
        <>
          <label>
            {uiText("找回幾天內參與過的討論串")}
            <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <label data-part="check">
            <Checkbox checked={groups} onChange={(e) => setGroups(e.target.checked)} />
            {uiText("包含標註我所在的 Slack 群組")}
          </label>
        </>
      )}
      {route?.enabled && projectId !== route.projectId && <small role="status">{uiText(moved)}</small>}
      {kind !== 'channel' && initialProject && projectId !== initialProject && (
        <small role="status">{uiText("標註和私訊會一起改到這個專案。")}</small>
      )}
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
    </div>
  )
}

const nameOf = (data) => {
  const account = accountOf(data)
  return domainOf(account.url) || account.teamId || 'Slack'
}
const receivingOf = (data) => data.routes.some((r) => r.enabled)
const statusOf = (data) =>
  data.blocked
    ? ''
    : data.sync.connected
      ? uiText('即時接收')
      : receivingOf(data) && data.sync.lastSync
        ? uiText('上次同步 ') + time(data.sync.lastSync)
        : ''

/** The list row: where mentions and private messages go, and anything that needs the person. */
function rowOf(data) {
  const { sync, routes } = data
  const main = routes.find((r) => r.channel === '*') || routes.find((r) => r.channel === 'dm')
  const project = main?.projectId || data.pinnedProjectId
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
              : '',
    attention: data.blocked || (held && !receivingOf(data)),
    project: project ? projectName(data.projects, project) : '',
    synced: sync.lastSync,
    error: sync.error || '',
  }
}

function Connection({ data, run, report, busy, back, notice }) {
  useUiLocale()
  const [adding, setAdding] = useState(false)
  const { sync, connection } = data
  const locked = busy || data.blocked
  const props = { data, run, busy: locked }
  const mention = data.routes.find((r) => r.channel === '*')
  const dm = data.routes.find((r) => r.channel === 'dm')
  const channels = data.routes.filter((r) => r.channel !== '*' && r.channel !== 'dm')
  const receiving = receivingOf(data)
  const gap = receiving && typeof sync.gap === 'string' && sync.gap
  return (
    <ConnectionDetail
      title="Slack"
      name={nameOf(data)}
      state={statusOf(data)}
      onBack={back}
      alerts={
        <>
          {notice}
          {(sync.error || gap || sync.retryAt > Date.now()) && (
            <div role="alert">
              {sync.error && <p>{sync.error}</p>}
              {gap && <p>{gap}</p>}
              {sync.retryAt > Date.now() && <p>{uiText("下次重試")} {time(sync.retryAt)}</p>}
            </div>
          )}
        </>
      }
      remove={
        <RemoveConnection
          disabled={busy}
          onRemove={() => run('disconnect', {})}
          note={uiText("停止同步，並清除這個工作區的同步紀錄與設定，無法復原。已開的任務和保管庫項目會保留。")}
        />
      }
    >
      {!data.conflict && (
        <section data-part="connection">
          <Token data={data} run={run} report={report} busy={busy} field="user" title={uiText("Slack 使用者權杖")} />
          <Token data={data} run={run} report={report} busy={busy} field="app" title={uiText("即時接收權杖（Socket Mode）")} />
          <article data-part="mentions">
            <header>
              <h2>{uiText("標註我")}</h2>
              <small>{stateOf(mention)}</small>
            </header>
            {connection.teamId ? (
              <Route key={JSON.stringify([mention, data.pinnedProjectId])} kind="mention" route={mention} {...props} />
            ) : (
              <p>{uiText("請先選擇 Slack 使用者權杖。")}</p>
            )}
          </article>
          <article data-part="dm">
            <header>
              <h2>{uiText("私訊")}</h2>
              <small>{stateOf(dm)}</small>
            </header>
            <Token data={data} run={run} report={report} busy={busy} field="dm" title={uiText("私訊專用權杖")} fallback={uiText("沿用 Slack 使用者權杖")} />
            <Route key={JSON.stringify([dm, data.pinnedProjectId])} kind="dm" route={dm} {...props} />
          </article>
          <article data-part="channels">
            <header>
              <h2>{uiText("頻道")}</h2>
              {connection.teamId && !adding && (
                <Button disabled={locked} onClick={() => setAdding(true)}>
                  {uiText("新增頻道")}
                </Button>
              )}
            </header>
            {channels.map((route) => (
              <details key={route.channel} data-part="channel">
                <summary>
                  <strong># {route.channel}</strong>
                  <span>{projectName(data.projects, route.projectId)}</span>
                  <small>{stateOf(route)}</small>
                </summary>
                <Route key={JSON.stringify(route)} kind="channel" route={route} {...props} />
              </details>
            ))}
            {adding && (
              <Route kind="channel" {...props} run={(method, input) => run(method, input, () => setAdding(false))} />
            )}
          </article>
          <footer>
            <Button disabled={locked || !receiving} onClick={() => run('sync', {})}>
              {uiText("立即同步")}
            </Button>
          </footer>
        </section>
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
      report(e?.message || uiText('操作未完成，請稍後再試。'))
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
          variant={data.connections.length ? undefined : 'primary'}
          disabled={busy}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={report}
        >
          {uiText("新增連線")}
        </CredentialButton>
      }
    >
      {alert}
      <Review call={call} />
    </ConnectionList>
  )
}

createRoot(document.getElementById('root')).render(<App />)
