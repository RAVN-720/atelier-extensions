import { Review } from '../../service/Review'
import { getLocale, msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronRight, X } from 'lucide-react'
import { Button, Checkbox, Input, Pressable } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, syncTime, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { Switch } from '../../view-ui/Switch'
import { SettingsSection } from '../../view-ui/Settings'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-github-pr.' + op, input)
const pickTitle = '選擇 GitHub 權杖'
const connectTitle = '連接 GitHub'
const triggers = [
  ['own', '我開的 PR 有新留言或審查'],
  ['joined', '我審查或留過言的 PR 有新回覆'],
  ['mention', '留言提及我'],
  ['review', '有人請我審查'],
]

/** Without its project or workflow an enabled rule reads nothing. */
const stopped = (rule) => rule.enabled && !!rule.error
const allStopped = ({ rules }) => rules.some(stopped) && !rules.some((rule) => rule.enabled && !stopped(rule))
const ruleState = (rule) => (stopped(rule) ? uiText('已停止') : rule.enabled ? uiText('同步中') : uiText('已暫停'))
const needsAccess = (data) => !!data.installUrl && !data.available.length && !data.reauth
function stateOf(data) {
  if (data.reauth) return uiText('需要重新連接')
  if (data.pending) return data.pending.enabled ? uiText('等待儲存庫') : uiText('已暫停')
  if (needsAccess(data)) return uiText('等待儲存庫')
  if (!data.rules.length) return uiText('已連線')
  return allStopped(data) ? uiText('已停止') : data.rules.some((rule) => rule.enabled) ? uiText('同步中') : uiText('已暫停')
}
const attention = (data) => data.reauth || allStopped(data)
/** Problems of the account itself, in words. They stop all of its rules. */
const accountProblems = (data) => [data.error && uiText(data.error), data.retryAt && msg`GitHub 讀取額度用完，${syncTime(data.retryAt)} 後繼續。`].filter(Boolean)
/** Problems of one rule, in words; each stays visible until it is solved. */
function ruleProblems(rule) {
  const lost = rule.unreadable.filter((r) => !r.retry).map((r) => r.name), later = rule.unreadable.filter((r) => r.retry).map((r) => r.name)
  const names = (list) => list.slice(0, 3).join(getLocale() === 'en' ? ', ' : '、') + (list.length > 3 ? msg` 等 ${list.length} 個` : '')
  return [rule.error && uiText(rule.error), lost.length && msg`無法讀取 ${names(lost)}。`, later.length && msg`${names(later)} 讀取失敗，會自動重試。`].filter(Boolean)
}
const stuck = (count) => (count ? [msg`有 ${count} 則內容無法開任務。`] : [])
const ruleError = (rule) => [...ruleProblems(rule), ...stuck(rule.undelivered.length)].join(' ')

/** What could not become a task, each with its place on GitHub. The host opens the links. */
function Undelivered({ id, items, disabled, run }) {
  const shown = items.slice(0, 5)
  return (
    <>
      {shown.map(({ key, kind, name, url }) => (
        <p role="alert" data-part="undelivered" key={key}>
          <span>
            <a href={url}>{name}</a> {kind === 'review_request' ? uiText('的審查邀請無法開任務。') : uiText('的留言無法開任務。')}
          </span>
          <Button disabled={disabled} aria-label={uiText('略過') + ' ' + name} onClick={() => run('dismiss', { id, key })}>
            {uiText('略過')}
          </Button>
        </p>
      ))}
      {items.length > shown.length && <p role="alert">{msg`另有 ${items.length - shown.length} 則內容無法開任務。`}</p>}
    </>
  )
}

const projectName = (projects, id) => projects.find((p) => p.id === id)?.name

/** The account's row: how many rules it has, and what needs the person in any of them. */
function rowOf(data, projects) {
  const troubled = data.rules.filter(ruleError)
  return {
    id: data.id,
    name: data.login,
    state: stateOf(data),
    attention: attention(data),
    project: data.rules.length ? msg`${data.rules.length} 條同步規則` : projectName(projects, data.pending?.projectId),
    synced: Math.max(0, ...data.rules.map((rule) => rule.synced ?? 0)) || null,
    error: [...accountProblems(data), ...troubled.map((rule) => msg`${rule.scope.name}：${ruleError(rule)}`), ...stuck(data.undelivered.length)].join(' '),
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

function VaultButton({ data, disabled, connect, onError }) {
  useUiLocale()
  return (
    <CredentialButton title={uiText(pickTitle)} disabled={disabled} onPick={(item) => connect({ id: data?.id, credential: item.id })} onError={onError}>
      {data?.kind === 'token' ? uiText('更換憑證') : uiText('指定憑證')}
    </CredentialButton>
  )
}

/** The account: its authorization, then its rules, each opening its own page. */
function Account({ data, projects, disabled, run, connect, onError, onOpen, back, notice, focus }) {
  useUiLocale()
  const { id, rules } = data
  const readable = data.available.length > 0
  const manage = () => globalThis.atelierView.openExternal(data.installUrl)
  // After the detail page has put the focus on its back control.
  useEffect(() => {
    if (focus) [...document.querySelectorAll('[data-part=connection-row]')].find((row) => row.dataset.id === focus)?.focus()
  }, [])
  return (
    <ConnectionDetail
      title="GitHub"
      name={data.login}
      state={stateOf(data)}
      attention={attention(data)}
      onBack={back}
      alerts={
        <>
          {notice}
          {accountProblems(data).map((text) => (
            <p role="alert" key={text}>{text}</p>
          ))}
          <Undelivered id={id} items={data.undelivered} disabled={disabled} run={run} />
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={
            data.kind === 'oauth'
              ? uiText('停止同步，並清除所有同步規則和讀取紀錄，無法復原。已開的任務會保留。訊息匣若也獲准使用這個帳號，仍可用它送出；要完全撤銷，請到 設定 → 憑證 → 連線應用程式。')
              : uiText('停止同步，並清除所有同步規則和讀取紀錄，無法復原。保管庫項目和已開的任務會保留。訊息匣若也獲准使用這個項目，仍可用它送出；要完全撤銷，請在 GitHub 撤銷權杖，再刪除保管庫項目。')
          }
        />
      }
    >
      <SettingsSection title={uiText('帳號設定')}>
        {data.kind === 'token' && (
          <div data-part="credential">
            <span>
              {uiText('保管庫項目')}
              <strong>{credentialLabel(data.credential) || uiText('已刪除')}</strong>
            </span>
          </div>
        )}
        <footer>
          {readable && data.installUrl && <Button onClick={manage}>{uiText('管理 GitHub 儲存庫權限')}</Button>}
          <SignInButton data={data} connect={connect} onError={onError} variant={data.reauth ? 'primary' : undefined} disabled={disabled}>
            {data.kind === 'oauth' ? uiText('重新連接') : uiText('改用 GitHub 登入')}
          </SignInButton>
          <VaultButton data={data} disabled={disabled} connect={connect} onError={onError} />
        </footer>
      </SettingsSection>
      <SettingsSection
        title={uiText('同步規則')}
        action={
          <Button variant={readable && !rules.length ? 'primary' : undefined} disabled={disabled || !readable} onClick={() => onOpen(adding)}>
            {uiText('新增同步規則')}
          </Button>
        }
      >
        {data.pending && <small>{pendingText(data.pending, projects)}</small>}
        {needsAccess(data) ? (
          <>
            <small>{uiText('請在 GitHub 選擇要授權的儲存庫，完成後這裡會自動更新。')}</small>
            <footer>
              <Button variant="primary" onClick={manage}>{uiText('在 GitHub 選擇儲存庫')}</Button>
            </footer>
          </>
        ) : !data.pending && !readable && <small>{uiText('目前沒有可讀取的儲存庫。')}</small>}
        {!data.pending && readable && !rules.length && <small>{uiText('尚未新增同步規則。')}</small>}
        {rules.length > 0 && <Rules rules={rules} projects={projects} onOpen={onOpen} />}
      </SettingsSection>
    </ConnectionDetail>
  )
}

/** A setting from before there were rules, for an account that could read no repository yet. */
function pendingText({ projectId, enabled }, projects) {
  const name = projectName(projects, projectId) ?? uiText('已刪除')
  return enabled ? msg`讀到儲存庫後會開始同步，專案：${name}。` : msg`讀到儲存庫後會建立暫停的同步規則，專案：${name}。`
}

/** The rows of the shared ConnectionList, inside the account's page. */
function Rules({ rules, projects, onOpen }) {
  useUiLocale()
  return (
    <ul role="list" data-part="rules">
      {rules.map((rule) => (
        <li key={rule.id}>
          <Pressable data-part="connection-row" data-id={rule.id} onClick={() => onOpen(rule.id)}>
            <span data-part="connection-row-text">
              <strong>{rule.scope.name}</strong>
              <small>{[projectName(projects, rule.projectId), rule.synced && msg`上次同步 ${syncTime(rule.synced)}`].filter(Boolean).join(' · ')}</small>
              {ruleError(rule) && <small data-tone="error">{ruleError(rule)}</small>}
            </span>
            <small data-part="connection-state" data-tone={stopped(rule) ? 'error' : undefined}>{ruleState(rule)}</small>
            <ChevronRight aria-hidden="true" size={18} />
          </Pressable>
        </li>
      ))}
    </ul>
  )
}

/** One rule, or a new one while `rule` is missing. */
function Rule({ data, rule, projects, disabled, run, onSaved, back, notice }) {
  useUiLocale()
  const { id } = data
  return (
    <ConnectionDetail
      title={data.login}
      name={rule ? rule.scope.name : uiText('新增同步規則')}
      state={rule && ruleState(rule)}
      attention={rule && stopped(rule)}
      onBack={back}
      alerts={
        <>
          {notice}
          {[...accountProblems(data), ...(rule ? ruleProblems(rule) : [])].map((text) => (
            <p role="alert" key={text}>{text}</p>
          ))}
          {rule && <Undelivered id={id} items={rule.undelivered} disabled={disabled} run={run} />}
        </>
      }
      remove={rule && <RemoveRule rule={rule} disabled={disabled} onRemove={() => run('removeRule', { id, rule: rule.id })} />}
    >
      <Fields
        data={data}
        rule={rule}
        projects={projects}
        disabled={disabled}
        run={run}
        onSaved={onSaved}
      />
    </ConnectionDetail>
  )
}

/** As RemoveConnection asks for an account. */
function RemoveRule({ rule, disabled, onRemove }) {
  useUiLocale()
  const [removing, confirm] = useState(false)
  const { name } = rule.scope
  return (
    <>
      <Button variant={removing ? 'danger' : 'secondary'} disabled={disabled} onBlur={() => confirm(false)} onClick={() => (removing ? onRemove() : confirm(true))}>
        {removing ? uiText('確認移除') : uiText('移除規則')}
      </Button>
      <small role={removing ? 'status' : undefined}>
        {rule.replaces
          ? msg`刪除這條規則的設定，無法復原。${name} 會改用 ${rule.replaces} 的規則，已開的任務會保留。`
          : msg`停止同步 ${name} 並刪除這條規則的設定，無法復原。已開的任務會保留。`}
      </small>
    </>
  )
}

const same = (a, b) => a?.type === b?.type && a?.id === b?.id
/** What new rules can be for: owners first, then repositories. One with a rule already cannot be chosen again. */
const optionsOf = (data) =>
  [
    ...data.owners.map(({ id, name }) => ({ scope: { type: 'owner', id }, name, label: msg`${name}（所有儲存庫）` })),
    ...data.available.map(({ id, name, owner }) => ({ scope: { type: 'repository', id }, owner, name, label: name })),
  ].map((option) => ({ ...option, taken: data.rules.some((rule) => same(rule.scope, option.scope)) }))
const picks = (scopes, scope) => scopes.some((s) => same(s, scope))
/** All repositories of a chosen owner come with it. */
const covered = (scopes, { owner }) => !!owner && picks(scopes, { type: 'owner', id: owner })

/** The owners and repositories to add a rule for, each its own. */
function Scopes({ options, value, onChange }) {
  useUiLocale()
  const [filter, setFilter] = useState('')
  const found = options.filter(({ name }) => name.toLowerCase().includes(filter.trim().toLowerCase()))
  const chosen = options.filter(({ scope }) => picks(value, scope))
  const drop = (scope) => onChange((old) => old.filter((s) => !same(s, scope)))
  return (
    <fieldset>
      <legend>{uiText('同步對象')}</legend>
      {options.length > 8 && (
        <Input type="search" aria-label={uiText('搜尋同步對象')} placeholder={uiText('搜尋')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      {!found.length && filter && <p role="status">{uiText('沒有符合搜尋的帳號或儲存庫。')}</p>}
      {found.length > 0 && (
        <div data-part="scopes">
          {found.map((option) => {
            const { scope, label, taken } = option, included = !taken && covered(value, option)
            return (
              <label key={scope.type + scope.id} data-part="check">
                <Checkbox
                  disabled={taken || included}
                  checked={included || picks(value, scope)}
                  onChange={(e) => (e.target.checked ? onChange((old) => [...old, scope]) : drop(scope))}
                />
                <span>{label}</span>
                {(taken || included) && <small>{taken ? uiText('已有規則') : uiText('已包含')}</small>}
              </label>
            )
          })}
        </div>
      )}
      {/* What a save would use, whatever is searched. */}
      {chosen.length > 0 && (
        <div data-part="chosen" role="group" aria-label={uiText('已選的同步對象')}>
          {chosen.map(({ scope, label }) => (
            <Button key={scope.type + scope.id} aria-label={msg`取消選取 ${label}`} onClick={() => drop(scope)}>
              {label}
              <X aria-hidden="true" size={14} />
            </Button>
          ))}
        </div>
      )}
    </fieldset>
  )
}

const names = triggers.map(([name]) => name)
/** A rule's settings as the form edits them. */
const formOf = (rule) => ({ projectId: rule.projectId || '', workflowId: rule.workflowId || '', ...rule.triggers, bots: rule.bots })
const inputOf = ({ projectId, workflowId, bots, ...when }) => ({ projectId, workflowId, triggers: Object.fromEntries(names.map((name) => [name, when[name]])), bots })
const fresh = { workflowId: null, enabled: false, triggers: { own: true, joined: true, mention: true, review: true }, bots: false }
function Fields({ data, rule, projects, disabled, run, onSaved }) {
  useUiLocale()
  const { id } = data
  const stored = rule ?? { ...fresh, projectId: projects.some((p) => p.id === data.projectId) ? data.projectId : null }
  const { enabled } = stored
  const saved = formOf(stored)
  const [picked, setPicked] = useState([])
  const options = rule ? [] : optionsOf(data)
  // Without what is gone, got a rule meanwhile, or comes with its owner.
  const chosen = options.filter((option) => picks(picked, option.scope) && !option.taken && !covered(picked, option))
  // Only what the person changed, so that a save or a refresh renews the rest and never takes an edit away.
  const [edits, setEdits] = useState({})
  const edit = (values) => setEdits((old) => ({ ...old, ...values }))
  useEffect(() => setEdits((old) => Object.fromEntries(Object.entries(old).filter(([name, value]) => value !== saved[name]))), [JSON.stringify(saved)])
  const values = { ...saved, ...edits }
  const { projectId, workflowId, bots } = values
  const workflows = projects.find((p) => p.id === projectId)?.workflows || []
  const changed = !rule || Object.keys(saved).some((name) => values[name] !== saved[name])
  const complete = projectId && (rule || chosen.length) && names.some((name) => values[name])
  const shown = useRef(false)
  useEffect(() => {
    shown.current = true
    return () => void (shown.current = false)
  }, [])
  const replaced = rule
    ? [rule.replaces].filter(Boolean)
    : data.rules.filter((r) => r.scope.type === 'owner' && chosen.some(({ owner }) => owner === r.scope.id)).map((r) => r.scope.name)
  const save = async (values) => {
    const result = await run('configure', { id, ...(rule ? { rule: rule.id } : { scopes: chosen.map(({ scope }) => scope) }), ...values })
    // Not after the person went elsewhere meanwhile.
    if (!rule && result?.rules && shown.current) onSaved(result.rules)
  }
  return (
    <SettingsSection title={uiText('同步規則')}>
      {rule?.synced && <small data-part="status">{msg`上次同步 ${syncTime(rule.synced)} · 接收 ${rule.delivered} 則`}</small>}
      {!rule && <Scopes options={options} value={chosen.map(({ scope }) => scope)} onChange={setPicked} />}
      {replaced.length > 0 && (
        <p data-part="replaces">
          {rule || chosen.length === 1
            ? msg`這個儲存庫不套用 ${replaced[0]} 的規則；暫停這條規則時也不會同步。`
            : msg`選取的儲存庫會有自己的規則，不套用 ${replaced.join(getLocale() === 'en' ? ', ' : '、')} 的規則；暫停時也不會同步。`}
        </p>
      )}
      <SelectField
        label={uiText('專案')}
        placeholder={uiText('選擇專案')}
        value={projectId}
        onChange={(value) => edit({ projectId: value, workflowId: '' })}
        options={projects.map((p) => ({ value: p.id, label: p.name }))}
      />
      <SelectField
        label={uiText('新任務的工作流程')}
        placeholder={uiText('選擇工作流程')}
        value={workflowId}
        onChange={(value) => edit({ workflowId: value })}
        options={[{ value: '', label: uiText('預設') }, ...workflows.map((w) => ({ value: w.id, label: w.name }))]}
      />
      <fieldset>
        <legend>{uiText('什麼時候開任務')}</legend>
        {triggers.map(([name, label]) => (
          <div key={name} data-part="toggle">
            {uiText(label)}
            <Switch checked={values[name]} aria-label={uiText(label)} onClick={() => edit({ [name]: !values[name] })} />
          </div>
        ))}
        <div data-part="toggle">
          {uiText('包含機器人的留言')}
          <Switch checked={bots} aria-label={uiText('包含機器人的留言')} onClick={() => edit({ bots: !bots })} />
        </div>
      </fieldset>
      <footer>
        {(!enabled || changed) && (
          <Button variant="primary" disabled={disabled || !complete} onClick={() => save({ ...inputOf(values), enabled: true })}>
            {enabled ? uiText('儲存') : uiText('啟用同步')}
          </Button>
        )}
        {!enabled && changed && (
          <Button disabled={disabled || !projectId || !(rule || chosen.length)} onClick={() => save({ ...inputOf(values), enabled: false })}>
            {uiText('只儲存')}
          </Button>
        )}
        {enabled && (
          <>
            <Button disabled={disabled || rule.busy} onClick={() => run('sync', { id, rule: rule.id })}>
              {uiText('立即同步')}
            </Button>
            <Button disabled={disabled} onClick={() => save({ ...inputOf(saved), enabled: false })}>
              {uiText('暫停同步')}
            </Button>
          </>
        )}
      </footer>
    </SettingsSection>
  )
}

/** Pages are `account` and, one level in, `account/rule`. */
const adding = 'new'
const pagesOf = (c) => [c.id, ...[...c.rules.map((rule) => rule.id), adding].map((rule) => c.id + '/' + rule)]

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [offline, setOffline] = useState(false), [pending, setPending] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? data.connections.flatMap(pagesOf) : [])
  const [account, rule] = (nav.selected ?? '').split('/')
  const page = nav.selected ?? ''
  const here = useRef(page)
  /** What went wrong by page, until the person leaves that page. */
  const [errors, setErrors] = useState({})
  const setError = (text, on = here.current) => setErrors((old) => ({ ...old, [on]: text }))
  useEffect(() => {
    here.current = page
    return () => setError('', page)
  }, [page])
  /** A rule made on the page that is open: the form stays, with what was changed while it was saved. */
  const [made, setMade] = useState(null)
  /** The rule last opened, whose row gets the focus back. */
  const opened = useRef(null)
  if (rule) opened.current = rule
  // Leaving a rule, or its removal, leads to its account.
  const [parent, left] = (!nav.selected && nav.returnTo?.split('/')) || []
  if (left && data?.connections.some((c) => c.id === parent)) nav.open(parent)
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('list')
      if (id !== latest.current) return
      failures.current = 0
      setOffline(false)
      setData((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      if (id === latest.current && ++failures.current >= 2) setOffline(true)
    }
  }
  const current = data?.connections.find((c) => c.id === account)
  const waiting = useRef(false)
  waiting.current = current && needsAccess(current) && !current.retryAt
  useEffect(() => {
    // The browser may finish installation without giving focus back to this frame.
    // Refresh the live list while waiting, then go back to local reads.
    let active = false, reading = false
    const renew = async () => {
      if (!active || !account || document.hidden || reading) return
      reading = true
      try {
        await call('repositories', { id: account })
        if (active) await load()
      } catch {
        // Keep the confirmed list during a transient GitHub failure.
      } finally {
        reading = false
      }
    }
    const stop = globalThis.atelierView.onState((state) => {
      const opened = state.active && !active
      active = state.active
      if (opened) {
        load()
        renew()
      }
    })
    const timer = setInterval(() => {
      if (!active) return
      load()
      if (waiting.current) renew()
    }, 15000)
    window.addEventListener('focus', renew)
    document.addEventListener('visibilitychange', renew)
    return () => {
      active = false
      stop()
      clearInterval(timer)
      window.removeEventListener('focus', renew)
      document.removeEventListener('visibilitychange', renew)
    }
  }, [account])
  const writing = useRef(false)
  async function run(op, input) {
    if (writing.current) return
    writing.current = true
    const from = here.current
    const timer = setTimeout(() => setPending(true), 1000)
    setError('', from)
    try {
      const result = await call(op, input)
      await load()
      return result
    } catch (e) {
      setError(uiText(e.message || '請檢查連線。'), from)
    } finally {
      clearTimeout(timer)
      writing.current = false
      setPending(false)
    }
  }
  const open = (id) => {
    opened.current = null
    nav.open(id)
  }
  async function connect(input) {
    const from = here.current
    const result = await run('connect', input)
    if (result?.id && here.current === from) open(result.id)
  }
  const error = [offline && uiText('無法讀取設定。'), errors[page]].filter(Boolean).join(' ')
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="GitHub" />
  const notice = error && <p role="alert">{error}</p>
  const common = { data: current, projects: data.projects, disabled: pending, run, notice }
  if (current && rule)
    return (
      <Rule
        key={rule === made ? adding : rule}
        {...common}
        rule={current.rules.find((r) => r.id === rule)}
        back={() => nav.open(account)}
        onSaved={([id, ...more]) => {
          // Several are shown together, on the account's page.
          opened.current = id
          if (more.length) return nav.open(account)
          setMade(id)
          nav.open(account + '/' + id)
        }}
      />
    )
  if (current)
    return <Account key={account} {...common} connect={connect} onError={setError} onOpen={(id) => nav.open(account + '/' + id)} back={nav.back} focus={opened.current} />
  return (
    <ConnectionList
      title="GitHub"
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={open}
      focus={nav.returnTo}
      add={
        <SignInButton variant="primary" disabled={pending} connect={connect} onError={setError}>
          {uiText(connectTitle)}
        </SignInButton>
      }
      advanced={
        <details data-part="advanced">
          <summary>{uiText('進階 · GitHub 權杖')}</summary>
          <VaultButton disabled={pending} connect={connect} onError={setError} />
        </details>
      }
    >
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
