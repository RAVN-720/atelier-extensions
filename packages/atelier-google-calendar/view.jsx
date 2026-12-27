import { readConfirmed, saveConfirmed, trackRead } from '../../view-ui/confirmed'
import { useConnectionRead } from '../../view-ui/connection-read'
import viewCatalog from './messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { Button, Checkbox } from '../../view-ui/Controls'
import { ConnectionList, ConnectionDetail, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { SettingsSection } from '../../view-ui/Settings'
import { SettingRow } from '../../view-ui/Layout'
import { SelectField } from '../../view-ui/SelectField'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { Create } from '../../google-service/Create'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-google-calendar.' + op, input)
const title = 'Google 日曆'
const connectTitle = '連接 Google 帳號'
const states = { get connected() { return uiText('已連線') }, get reauth() { return uiText('需要重新連接') } }

function Sources({ data, pending, run }) {
  const { id, account, canCreate, write } = data
  const [result, setResult] = useState(null)
  const [draft, setDraft] = useState(null)
  const [destination, setDestination] = useState('primary')
  const [unavailable, setUnavailable] = useState(false)
  const latest = useRef(0)
  const reload = useRef(null)
  useEffect(() => {
    let active = false, live = false, retry
    const scope = ['sources', id]
    void readConfirmed(scope).then(saved => {
      if (active && !live && saved) setResult(old => old ?? saved)
    })
    const failed = () => {
      retry = setTimeout(() => active && load(), 5000)
    }
    const load = async () => {
      clearTimeout(retry)
      const ticket = ++latest.current
      try {
        const next = await trackRead(call('sources', { id }).then(value => {
          if (value.stale) {
            if (ticket === latest.current && value.calendars.length) setResult(old => old ?? value)
            throw new Error('Stale calendar sources')
          }
          return value
        }), scope)
        if (ticket !== latest.current) return
        if (next.state !== 'connected') {
          setResult(next)
          setUnavailable(true)
          return
        }
        live = true
        saveConfirmed(scope, next)
        setUnavailable(false)
        setResult(old => JSON.stringify(old) === JSON.stringify(next) ? old : next)
      } catch {
        if (ticket === latest.current) failed()
      }
    }
    reload.current = load
    const stop = globalThis.atelierView.onState(state => {
      if (!active && state.active) load()
      active = state.active
    })
    const timer = setInterval(() => active && load(), 60000)
    return () => { active = false; latest.current++; clearTimeout(retry); stop(); clearInterval(timer); void trackRead(Promise.resolve(), scope) }
  }, [id])
  const calendars = result?.calendars ?? []
  const selected = calendars.filter(c => c.selected).map(c => c.id)
  const checked = draft ?? selected
  const changed = selected.length !== checked.length || checked.some(key => !selected.includes(key))
  const writable = calendars.filter(c => c.writable && !c.primary)
  const missing = destination !== 'primary' && !writable.some(c => c.id === destination)
  const save = async () => {
    const response = await run('select', { id, calendarIds: checked })
    if (response) {
      latest.current++
      setResult(response)
      saveConfirmed(['sources', id], response)
      setDraft(null)
      setUnavailable(false)
    }
  }
  return <>
    <SettingsSection title={uiText('時間盒的日曆來源')}>
      {unavailable && <footer>
        <p role="alert">{uiText('無法更新日曆來源。')}</p>
        <Button disabled={pending} onClick={() => reload.current()}>{uiText('重試')}</Button>
      </footer>}
      {!result && !unavailable && <LoadingSkeleton label={uiText('日曆來源')} />}
      {result?.error && !result.stale && !unavailable && <p role="alert">{uiText(result.error)}</p>}
      {result && !calendars.length && !unavailable && <p>{uiText('找不到可用的日曆。')}</p>}
      {calendars.map(c => <label key={c.id} data-append-key={c.id}>
        <Checkbox value={c.id} checked={checked.includes(c.id)} disabled={pending}
          onChange={e => setDraft(e.target.checked ? [...checked, c.id] : checked.filter(key => key !== c.id))}/>
        <span>{c.name}{c.busyOnly && <small> · {uiText('只顯示忙碌時段')}</small>}</span>
      </label>)}
      {changed && <footer>
        <Button variant="primary" onClick={save} disabled={pending || unavailable}>{uiText('儲存')}</Button>
        <Button disabled={pending} onClick={() => setDraft(null)}>{uiText('取消')}</Button>
      </footer>}
    </SettingsSection>
    <SettingsSection title={uiText('時間盒寫入位置')}>
      <SettingRow label={data.calendarName}>
        {write ? <small>{uiText('新時間盒會寫入此帳號')}</small>
          : <Button disabled={pending} onClick={() => run('destination', { id })}>{uiText('將新時間盒寫入此帳號')}</Button>}
      </SettingRow>
    </SettingsSection>
    {canCreate && <SettingsSection title={uiText('新增活動')}>
      <SelectField label={uiText('日曆')} isDisabled={pending} value={destination} onChange={setDestination}
        options={[{ value: 'primary', label: uiText('主要日曆') },
          ...(missing ? [{ value: destination, label: uiText('日曆已無法使用'), disabled: true }] : []),
          ...writable.map(c => ({ value: c.id, label: c.name }))]} />
      <Create event disabled={pending || missing} submit={input => run('create', { account, calendarId: destination, ...input })}/>
    </SettingsSection>}
  </>
}

function App() {
  useUiLocale()
  const [data, load] = useConnectionRead(() => call('status', { all: true }))
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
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
  const notice = error && <p role="alert">{error}</p>
  const connections = data?.connections ?? []
  const nav = useConnectionNav(connections.map(c => c.id))
  if (!data) return <LoadingSkeleton label={uiText(title)} />
  const current = connections.find(c => c.id === nav.selected)
  const connect = (
    <ConnectAccountButton
      provider="google"
      account={current?.account ?? undefined}
      title={uiText(connectTitle)}
      variant={!current || current.state === 'reauth' ? 'primary' : undefined}
      disabled={pending}
      onConnect={async grant => {
        const added = await run('link', { credential: grant.id, ...(current ? { id: current.id } : { add: true }) })
        if (added?.id) nav.open(added.id)
      }}
      onError={setError}
    >
      {current?.kind === 'account' ? uiText('重新連接') : uiText('連接 Google 帳號')}
    </ConnectAccountButton>
  )
  const name = c => c.account || uiText('OAuth 用戶端')
  if (!current) return (
    <ConnectionList title={uiText(title)} rows={connections.map(c => ({
      id: c.id, name: name(c), state: states[c.state], attention: c.state === 'reauth', error: c.error && uiText(c.error),
      project: [msg`已選擇 ${c.selectedCount} 個日曆`, c.write && uiText('時間盒寫入帳號')].filter(Boolean).join(' · ')
    }))} onOpen={id => { setError(''); nav.open(id) }} focus={nav.returnTo} add={connect}>
      {notice}
      {connections.length > 0 && !connections.some(c => c.write) && <p role="alert">{uiText('選擇一個帳號來寫入新時間盒。')}</p>}
    </ConnectionList>
  )
  const { id, state, kind, calendarName } = current
  return (
    <ConnectionDetail
      key={id}
      title={uiText(title)}
      name={name(current)}
      state={states[state]}
      onBack={() => { setError(''); nav.back() }}
      attention={state === 'reauth'}
      alerts={<>
        {notice}
        {current.error && <p role="alert">{uiText(current.error)}</p>}
      </>}
      remove={
        <RemoveConnection
          disabled={pending}
          onRemove={() => run('disconnect', { id })}
          note={
            kind === 'account'
              ? msg`時間盒不再讀寫此帳號，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。「${calendarName}」會保留。`
              : msg`時間盒不再讀寫此帳號並刪除儲存的授權，無法復原。「${calendarName}」會保留。`
          }
        />
      }
    >
      <SettingsSection title={uiText('帳號設定')} action={connect}>
        {!current.canCreate && state === 'connected' && <p>{uiText('重新連接 Google 帳號以管理日曆和活動。')}</p>}
      </SettingsSection>
      {state === 'connected' && <Sources data={current} pending={pending} run={run}/>}
    </ConnectionDetail>
  )
}
createRoot(document.getElementById('root')).render(<App />)
