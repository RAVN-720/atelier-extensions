import { getLocale, msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox, Input } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, syncTime, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { Switch } from '../../view-ui/Switch'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-github-pr.' + op, input)
const pickTitle = '選擇 GitHub 權杖'
const connectTitle = '連接 GitHub'
const triggers = [
  ['own', '我開的 PR 有新留言或審查'],
  ['mention', '留言提及我'],
  ['review', '有人請我審查'],
]

const stateOf = (data) => (data.reauth ? uiText('需要重新連接') : data.enabled ? uiText('同步中') : uiText('已暫停'))
/** Problems of one connection, in words; each stays visible until it is solved. */
function problems(data) {
  const lost = data.unreadable.filter((r) => !r.retry).map((r) => r.name), later = data.unreadable.filter((r) => r.retry).map((r) => r.name)
  const names = (list) => list.slice(0, 3).join(getLocale() === 'en' ? ', ' : '、') + (list.length > 3 ? msg` 等 ${list.length} 個` : '')
  return [
    data.error && uiText(data.error),
    data.retryAt && msg`GitHub 讀取額度用完，${syncTime(data.retryAt)} 後繼續。`,
    lost.length && msg`無法讀取 ${names(lost)}。`,
    later.length && msg`${names(later)} 讀取失敗，會自動重試。`,
  ].filter(Boolean)
}

/** What could not become a task, each with its place on GitHub. The host opens the links. */
function Undelivered({ data, disabled, run }) {
  const shown = data.undelivered.slice(0, 5)
  return (
    <>
      {shown.map(({ key, kind, name, url }) => (
        <p role="alert" data-part="undelivered" key={key}>
          <span>
            <a href={url}>{name}</a> {kind === 'review_request' ? uiText('的審查邀請無法開任務。') : uiText('的留言無法開任務。')}
          </span>
          <Button disabled={disabled} aria-label={uiText('略過') + ' ' + name} onClick={() => run('dismiss', { id: data.id, key })}>
            {uiText('略過')}
          </Button>
        </p>
      ))}
      {data.undelivered.length > shown.length && <p role="alert">{msg`另有 ${data.undelivered.length - shown.length} 則內容無法開任務。`}</p>}
    </>
  )
}

function rowOf(data, projects) {
  return {
    id: data.id,
    name: data.login,
    state: stateOf(data),
    attention: data.reauth,
    project: projects.find((p) => p.id === data.projectId)?.name,
    synced: data.synced,
    error: [...problems(data), data.undelivered.length && msg`有 ${data.undelivered.length} 則內容無法開任務。`].filter(Boolean).join(' '),
  }
}

/**
 * The shared ConnectAccountButton plus `connection` (API 1.35): signing in again must be the same person, also after a
 * rename. It stays here until the packages that share that button are released again.
 */
function SignInButton({ data, connect, onError, ...props }) {
  async function signIn() {
    try {
      const grant = await globalThis.atelierView.requestHost('connect-account', {
        provider: 'github',
        title: uiText(connectTitle),
        ...(data && { account: data.login }),
        ...(data?.broker && { connection: data.broker }),
      })
      if (grant) await connect({ id: data?.id, credential: grant.id })
    } catch (error) {
      onError(error?.message || uiText('無法連接帳號。'))
    }
  }
  return <Button type="button" onClick={signIn} {...props} />
}

/** Both ways to authorize; with `id` they renew that account. */
function Authorize({ data, disabled, primary, connect, onError }) {
  useUiLocale()
  const id = data?.id
  return (
    <>
      <SignInButton data={data} connect={connect} onError={onError} variant={primary ? 'primary' : undefined} disabled={disabled}>
        {data ? (data.kind === 'oauth' ? uiText('重新連接') : uiText('改用 GitHub 登入')) : uiText(connectTitle)}
      </SignInButton>
      <CredentialButton title={uiText(pickTitle)} disabled={disabled} onPick={(item) => connect({ id, credential: item.id })} onError={onError}>
        {data?.kind === 'token' ? uiText('更換憑證') : uiText('指定憑證')}
      </CredentialButton>
    </>
  )
}

function Connection({ data, projects, disabled, run, connect, onError, back, notice }) {
  useUiLocale()
  const { id } = data
  useEffect(() => {
    // The person may have changed the repositories on GitHub; the list renews in place when they come back.
    const renew = () => void call('repositories', { id }).then(() => run.quiet(), () => {})
    renew()
    window.addEventListener('focus', renew)
    return () => window.removeEventListener('focus', renew)
  }, [id])
  return (
    <ConnectionDetail
      title="GitHub"
      name={data.login}
      state={stateOf(data)}
      attention={data.reauth}
      onBack={back}
      alerts={
        <>
          {notice}
          {problems(data).map((text) => (
            <p role="alert" key={text}>{text}</p>
          ))}
          <Undelivered data={data} disabled={disabled} run={run} />
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={
            data.kind === 'oauth'
              ? uiText('停止同步並清除讀取紀錄，無法復原。已開的任務會保留。訊息匣若也獲准使用這個帳號，仍可用它送出；要完全撤銷，請到 設定 → 憑證 → 連線應用程式。')
              : uiText('停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。訊息匣若也獲准使用這個項目，仍可用它送出；要完全撤銷，請在 GitHub 撤銷權杖，再刪除保管庫項目。')
          }
        />
      }
    >
      <section aria-label={uiText('授權')}>
        {data.kind === 'token' && (
          <div data-part="credential">
            <span>
              {uiText('保管庫項目')}
              <strong>{credentialLabel(data.credential) || uiText('已刪除')}</strong>
            </span>
          </div>
        )}
        <footer>
          <Authorize data={data} primary={data.reauth} disabled={disabled} connect={connect} onError={onError} />
        </footer>
      </section>
      <Fields
        // Saved settings refill the form; pausing or a refresh of anything else leaves edits alone.
        key={JSON.stringify([data.projectId, data.workflowId, data.all, data.repositories, data.triggers, data.bots])}
        data={data}
        projects={projects}
        disabled={disabled}
        run={run}
      />
    </ConnectionDetail>
  )
}

function Repositories({ data, every, setEvery, chosen, setChosen }) {
  useUiLocale()
  const [filter, setFilter] = useState('')
  const known = new Set(data.available.map((r) => r.id))
  // A chosen repository out of reach stays in the list so it can be taken out.
  const options = [...data.available, ...data.unreadable.filter((r) => !known.has(r.id))]
  const shown = options.filter((r) => r.name.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <>
      <SelectField
        label={uiText('儲存庫')}
        value={every ? 'all' : 'chosen'}
        onChange={(value) => setEvery(value === 'all')}
        options={[
          { value: 'all', label: msg`全部可讀取的（${data.available.length}）` },
          { value: 'chosen', label: every ? uiText('只同步選擇的') : msg`只同步選擇的（${chosen.length}）` },
        ]}
      />
      {!every && options.length > 8 && (
        <Input type="search" aria-label={uiText('搜尋儲存庫')} placeholder={uiText('搜尋儲存庫')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      {!every && shown.length > 0 && (
        <div data-part="repositories" role="group" aria-label={uiText('儲存庫')}>
          {shown.map((r) => (
            <label key={r.id} data-part="check">
              <Checkbox checked={chosen.includes(r.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, r.id] : chosen.filter((id) => id !== r.id))} />
              <span>{r.name}</span>
            </label>
          ))}
        </div>
      )}
    </>
  )
}

function Fields({ data, projects, disabled, run }) {
  useUiLocale()
  const { id, enabled, busy } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [workflowId, setWorkflow] = useState(data.workflowId || '')
  const [every, setEvery] = useState(data.all)
  const [chosen, setChosen] = useState(data.repositories)
  const [when, setWhen] = useState(data.triggers)
  const [bots, setBots] = useState(data.bots)
  const workflows = projects.find((p) => p.id === projectId)?.workflows || []
  const form = (values) => JSON.stringify([values.projectId || '', values.workflowId || '', values.all, [...values.repositories].sort(), triggers.map(([name]) => values.triggers[name]), values.bots])
  const input = { projectId, workflowId, all: every, repositories: chosen, triggers: when, bots }
  const changed = form(input) !== form(data)
  const complete = projectId && (every || chosen.length > 0) && triggers.some(([name]) => when[name])
  return (
    <section aria-label={uiText('同步')}>
      {data.synced && (
        <span data-part="status">{msg`上次同步 ${syncTime(data.synced)} · 接收 ${data.delivered} 則`}</span>
      )}
      <SelectField
        label={uiText('專案')}
        placeholder={uiText('選擇專案')}
        value={projectId}
        onChange={(value) => (setProject(value), setWorkflow(''))}
        options={projects.map((p) => ({ value: p.id, label: p.name }))}
      />
      <SelectField
        label={uiText('新任務的工作流程')}
        placeholder={uiText('選擇工作流程')}
        value={workflowId}
        onChange={setWorkflow}
        options={[{ value: '', label: uiText('預設') }, ...workflows.map((w) => ({ value: w.id, label: w.name }))]}
      />
      <Repositories data={data} every={every} setEvery={setEvery} chosen={chosen} setChosen={setChosen} />
      {data.installUrl && (
        <footer>
          <Button variant={data.available.length ? undefined : 'primary'} onClick={() => globalThis.atelierView.openExternal(data.installUrl)}>
            {uiText('在 GitHub 選擇儲存庫')}
          </Button>
        </footer>
      )}
      <fieldset>
        <legend>{uiText('什麼時候開任務')}</legend>
        {triggers.map(([name, label]) => (
          <div key={name} data-part="toggle">
            {uiText(label)}
            <Switch checked={when[name]} aria-label={uiText(label)} onClick={() => setWhen({ ...when, [name]: !when[name] })} />
          </div>
        ))}
        <div data-part="toggle">
          {uiText('包含機器人的留言')}
          <Switch checked={bots} aria-label={uiText('包含機器人的留言')} onClick={() => setBots(!bots)} />
        </div>
      </fieldset>
      <footer>
        {(!enabled || changed) && (
          <Button variant="primary" disabled={disabled || !complete} onClick={() => run('configure', { id, ...input, enabled: true })}>
            {enabled ? uiText('儲存') : uiText('啟用同步')}
          </Button>
        )}
        {!enabled && changed && data.projectId && (
          <Button disabled={disabled || !projectId} onClick={() => run('configure', { id, ...input, enabled: false })}>
            {uiText('只儲存')}
          </Button>
        )}
        {enabled && (
          <>
            <Button disabled={disabled || busy} onClick={() => run('sync', { id })}>
              {uiText('立即同步')}
            </Button>
            <Button
              disabled={disabled}
              onClick={() =>
                run('configure', { id, projectId: data.projectId, workflowId: data.workflowId, all: data.all, repositories: data.repositories, triggers: data.triggers, bots: data.bots, enabled: false })
              }
            >
              {uiText('暫停同步')}
            </Button>
          </>
        )}
      </footer>
    </section>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('list')
      if (id !== latest.current) return
      failures.current = 0
      setData((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      if (id === latest.current && ++failures.current >= 2) setError(uiText('無法讀取設定。'))
    }
  }
  useEffect(() => {
    // Calls are refused until the host marks the view active, so the first read waits for that.
    let active = false
    const stop = globalThis.atelierView.onState((state) => {
      if (state.active && !active) load()
      active = state.active
    })
    const timer = setInterval(() => active && load(), 15000)
    return () => (stop(), clearInterval(timer))
  }, [])
  async function run(op, input) {
    setPending(true)
    setError('')
    try {
      const result = await call(op, input)
      await load()
      return result
    } catch (e) {
      setError(uiText(e.message || '請檢查連線。'))
    } finally {
      setPending(false)
    }
  }
  run.quiet = load
  async function connect(input) {
    const result = await run('connect', input)
    if (result?.id) nav.open(result.id)
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="GitHub" />
  const notice = error && <p role="alert">{error}</p>
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection key={current.id} data={current} projects={data.projects} disabled={pending} run={run} connect={connect} onError={setError} back={nav.back} notice={notice} />
    )
  return (
    <ConnectionList
      title="GitHub"
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={<Authorize primary disabled={pending} connect={connect} onError={setError} />}
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
