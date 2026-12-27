import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionList, ConnectionDetail, RemoveConnection, syncTime, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton } from '../../view-ui/CredentialButton'
import { Button } from '../../view-ui/Controls'
import { SettingRow } from '../../view-ui/Layout'
import { SettingsSection } from '../../view-ui/Settings'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { createRefreshChannel } from '../../view-ui/reads'
import { compiledMessages, useLocale } from '../../view-ui/catalog'
import catalog from './messages.compiled.json'
const { t } = compiledMessages(catalog)
const call = (name, input) => globalThis.atelierView.call('atelier-discord.' + name, input)

function Routes({ data, busy, run }) {
  const [selection, choose] = useState(() => Object.fromEntries(data.routes.map(r => [r.kind, r.id])))
  return <SettingsSection title={t('接收頻道')}>
    {['help','feedback'].map(kind => <SelectField key={kind}
      label={t(kind === 'help' ? '求助' : '意見回饋')}
      value={selection[kind] || ''} onChange={value => choose({ ...selection, [kind]: value })}
      options={[{ value: '', label: t('不接收') }, ...data.options.map(row => ({ value: row.id, label: '#' + row.name }))]} />)}
    <small>{t('只接收啟用後的新訊息。請開啟 Bot 的 Message Content Intent。')}</small>
    <footer><Button variant="primary" disabled={busy} onClick={() => run('routes', selection)}>{t('儲存頻道')}</Button></footer>
  </SettingsSection>
}

function App() {
  useLocale()
  const [data, set] = useState(null)
  const [problem, report] = useState('')
  const [warning, warn] = useState('')
  const [busy, lock] = useState(false)
  const writing = useRef(false)
  const reader = useRef()
  const nav = useConnectionNav(data?.connections.map(c => c.id) || [])
  useEffect(() => {
    let last = '', failures = 0
    const channel = createRefreshChannel(() => call('list', {}), value => {
      const next = JSON.stringify(value)
      if (last !== next) set(value)
      last = next
      failures = 0
      warn('')
    }, () => { if (!last || ++failures > 1) warn('無法載入 Discord 設定。') })
    reader.current = channel
    const off = globalThis.atelierView.onState?.(state => {
      channel.setEnabled(state.active !== false)
      if (state.active) channel.refresh()
    })
    channel.refresh()
    const timer = setInterval(channel.refresh, 15000)
    return () => { off?.(); channel.stop(); clearInterval(timer) }
  }, [])
  const selected = data?.connections.find(c => c.id === nav.selected)
  async function run(name, input = {}) {
    if (writing.current) return
    writing.current = true
    const timer = setTimeout(() => lock(true), 1000)
    try {
      await call(name, { id: selected?.id, ...input })
      report('')
      if (!selected && name === 'connect') nav.expectNew()
      reader.current.invalidate()
    } catch (e) { report(e.message || '無法載入 Discord 設定。') }
    finally {
      writing.current = false
      clearTimeout(timer)
      lock(false)
      reader.current.refresh()
    }
  }
  if (!data) return warning ? <p role="alert">{t(warning)}</p> : <LoadingSkeleton label="Discord" />
  const alert = problem || warning || selected?.error
  const notice = alert && <p role="alert">{t(alert)}</p>
  const pick = (method, title, caption) => <CredentialButton title={t(title)} disabled={busy}
    onPick={item => run(method, { credential: item.id })} onError={report}>{t(caption)}</CredentialButton>
  const webhook = pick('connect', '選擇專案的 Discord Webhook', selected ? '更換 Webhook' : '新增公告 Webhook')
  const state = c => t(c.routes.length ? '接收中' : '僅公告')
  const name = c => c.name + ' · ' + c.id
  if (!selected) return <ConnectionList title="Discord" rows={data.connections.map(c => ({
    ...c, name: name(c), state: state(c), error: c.error && t(c.error), attention: !!c.error
  }))} add={webhook} onOpen={nav.open} focus={nav.returnTo}>{notice}</ConnectionList>
  return <ConnectionDetail title="Discord" name={name(selected)} alerts={notice}
    state={state(selected)} onBack={() => { report(''); nav.back() }}
    remove={<RemoveConnection disabled={busy} onRemove={() => run('disconnect')}
      note={t('停止接收新訊息並移除此連線，不會刪除專案任務或保管庫憑證。')} />}>
    <SettingsSection title={t('公告頻道')} action={<Button disabled={busy} onClick={() => run('sync')}>{t('立即同步')}</Button>}>
      <SettingRow label={t('專案')}>{selected.project}</SettingRow>
      <SettingRow label={'#' + selected.channel}>{webhook}</SettingRow>
      <SettingRow label={selected.bot || 'Bot'}>
        {selected.bot && <Button disabled={busy} onClick={() => run('bot', { credential: null })}>{t('停用 Bot')}</Button>}
        {pick('bot', '選擇 Discord Bot 權杖', selected.bot ? '更換 Bot' : '選擇 Discord Bot 權杖')}
      </SettingRow>
      {selected.synced && <SettingRow label={t('上次同步')}>{syncTime(selected.synced)}</SettingRow>}
      <small>{t('在訊息匣的「直接送出設定」選擇同一個專案的 Webhook 和 Bot，即可審核、排程及發送。')}</small>
    </SettingsSection>
    {selected.bot && <Routes key={selected.id + JSON.stringify(selected.routes)} data={selected} busy={busy} run={run} />}
  </ConnectionDetail>
}

createRoot(document.getElementById('root')).render(<App />)
