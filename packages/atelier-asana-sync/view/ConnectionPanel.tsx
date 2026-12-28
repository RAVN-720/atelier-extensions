import { Activity, useEffect, useState, type ReactNode } from 'react'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText, msg } = compiledMessages(viewCatalog)
import { Button, Input } from '../../../view-ui/Controls'
import { ConnectionList, ConnectionDetail } from '../../../view-ui/Connections'
import { useInboxConnectionNav } from '../../../view-ui/useInboxConnectionNav'
import { SettingRow } from '../../../view-ui/Layout'
import { SettingsSection } from '../../../view-ui/Settings'
import { CredentialButton, credentialLabel } from '../../../view-ui/CredentialButton'
import { Dialog } from '../../../view-ui/Overlay'
import { SelectField } from '../../../view-ui/SelectField'
import type { Account } from './contracts'
import { accountLabel } from './rule-model'
import type { AsanaSync } from './useAsanaSync'

const SCOPES = 'users:read workspaces:read projects:read tasks:read stories:read tasks:write'

function rowOf(account: Account) {
  const name = accountLabel(account)
  const state = !account.connected ? uiText('已中斷連線') : account.needsReconnect ? uiText('需要重新連接') : uiText('已連線')
  const project = [account.email !== name && account.email, account.workspaces?.map(w => w.name).filter(Boolean).join(' · ')].filter(Boolean).join(' · ')
  return { id: account.id, name, state, project, attention: !account.connected || account.needsReconnect }
}

/** Keep the OAuth setup form mounted when checking an existing account. */
export function ConnectionPanel({ sync, alerts, children, detail }: { detail: (account: Account) => ReactNode; sync: AsanaSync; alerts: ReactNode; children: ReactNode }) {
  useUiLocale()
  const data = sync.data!
  const { app, accounts } = data
  const vault = Boolean(data.supported.vault)
  const nav = useInboxConnectionNav(accounts.map(account => account.id), sync.view)
  const account = accounts.find(account => account.id === nav.selected)
  const [editingApp, setEditingApp] = useState(false)
  const [pickError, setPickError] = useState<string | null>(null)
  const [clientId, setClientId] = useState(app?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [scopeMode, setScopeMode] = useState<'scoped' | 'full'>(app?.scopeMode ?? 'scoped')
  const [connecting, setConnecting] = useState<{ accountId: string | null; url: string } | null>(null)
  const [code, setCode] = useState('')
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null)
  // Escape, back and a removed account must leave the same clean detail state.
  useEffect(() => {
    setConfirmDisconnect(null)
    setPickError(null)
    if (connecting?.accountId && connecting.accountId !== account?.id) {
      setConnecting(null)
      setCode('')
    }
  }, [account?.id, connecting?.accountId])
  const busy = Boolean(sync.writing) || sync.uncertain
  const lock = sync.lockedLook || sync.uncertain

  const saveApp = async () => {
    if (busy) return
    if (await sync.write('saveApp', { clientId, clientSecret, scopeMode })) { setEditingApp(false); setClientSecret('') }
  }
  const connect = async (accountId: string | null) => {
    if (busy) return
    const result = await sync.write<{ url: string }>('startConnect', accountId ? { accountId } : {})
    if (!result?.url) return
    setCode('')
    setConnecting({ accountId, url: result.url })
    sync.openExternal(result.url)
  }
  const cancelConnect = () => { setConnecting(null); setCode('') }
  const finish = async () => {
    if (busy) return
    if (await sync.write('finishConnect', { code })) cancelConnect()
  }
  const pickItem = (label: string, accountId?: string) => <CredentialButton title={uiText("選擇 Asana 個人存取權杖")}
    variant={accountId || app ? 'secondary' : 'primary'} disabled={lock} aria-disabled={busy || undefined} onError={setPickError}
    onPick={async (item: { id: string }) => {
      setPickError(null)
      if (await sync.write('connectItem', { credential: item.id, ...(accountId ? { accountId } : {}) })) cancelConnect()
    }}>{label}</CredentialButton>
  const disconnect = async (accountId: string) => {
    if (busy) return
    if (await sync.write('disconnect', { accountId })) setConfirmDisconnect(null)
  }

  const warnings = <>
    {alerts}
    {pickError && <p className="as-error" role="alert">{pickError}</p>}
    {!data.supported.oauth && <p role="alert">{uiText("這版 Atelier 不支援在設定頁連結 Asana，請先更新 Atelier。")}</p>}
  </>
  const codeForm = connecting && <form className="connect-code" onSubmit={event => { event.preventDefault(); void finish() }}>
    <div className="account-actions">
      <Button disabled={lock} aria-disabled={busy || undefined} onClick={() => sync.openExternal(connecting.url)}>{uiText("開啟 Asana 授權頁")}</Button>
    </div>
    <label>{uiText("貼上 Asana 顯示的授權碼")}
      <Input type="text" required value={code} autoFocus autoComplete="off" spellCheck={false} onChange={event => setCode(event.currentTarget.value)}/>
    </label>
    <div className="actions">
      <Button onClick={cancelConnect}>{uiText("取消")}</Button>
      <Button type="submit" variant="primary" disabled={lock || !code.trim()} aria-disabled={busy || undefined}>{uiText("完成連線")}</Button>
    </div>
  </form>
  const setup = <Button variant={app || vault ? 'secondary' : 'primary'} onClick={() => {
    setClientId(app?.clientId ?? '')
    setScopeMode(app?.scopeMode ?? 'scoped')
    setEditingApp(true)
  }}>{app ? uiText('變更應用程式設定') : uiText('設定 Asana 應用程式')}</Button>
  const login = <Button variant="primary" disabled={lock} aria-disabled={busy || undefined} onClick={() => void connect(null)}>
    {uiText('用 Asana 登入')}
  </Button>
  const choosing = data.supported.oauth && !connecting && !editingApp
  const appForm = editingApp && <SettingsSection title={uiText('Asana 應用程式')}>
    <form className="app-form" onSubmit={event => { event.preventDefault(); void saveApp() }}>
      <p className="hint">{msg`在 Asana 開發者主控台建立應用程式，重新導向網址填「${data.redirectUri}」，權限選「${SCOPES}」。`}</p>
      <div className="fields">
        <label>{uiText("用戶端 ID")}
          <Input type="text" value={clientId} autoFocus autoComplete="off" spellCheck={false} onChange={event => setClientId(event.currentTarget.value)}/>
        </label>
        <label>{uiText("用戶端密鑰")}
          <Input type="password" value={clientSecret} autoComplete="off" placeholder={app ? uiText('留空沿用已儲存的密鑰') : ''} onChange={event => setClientSecret(event.currentTarget.value)}/>
        </label>
        <SelectField label={uiText("授權範圍")} value={scopeMode} onChange={value => setScopeMode(value === 'full' ? 'full' : 'scoped')}
          options={[{ value: 'scoped', label: uiText('指定權限（新應用程式）') }, { value: 'full', label: uiText('完整權限（舊應用程式）') }]}/>
      </div>
      <div className="actions">
        <Button onClick={() => { setEditingApp(false); setClientSecret('') }}>{uiText("取消")}</Button>
        <Button type="submit" variant="primary" disabled={lock || !clientId.trim()} aria-disabled={busy || undefined}>{uiText("儲存應用程式設定")}</Button>
      </div>
    </form>
  </SettingsSection>
  const row = account && rowOf(account)
  return <>
    <Activity mode={account ? 'hidden' : 'visible'}>
      <ConnectionList title="Asana" rows={accounts.map(item => {
        const row = rowOf(item)
        const count = data.rules.filter(rule => rule.accountId === item.id).length
        return { ...row, project: [row.project, msg`${count} 條同步規則`].filter(Boolean).join(' · ') }
      })} onOpen={nav.open} focus={nav.returnTo}
        add={choosing && (app ? login : vault ? pickItem(uiText('選擇 Asana 個人存取權杖')) : setup)}
        advanced={choosing && (app || vault) && <SettingRow label={vault && app ? uiText('權杖與應用程式設定') : uiText('Asana OAuth 應用程式')}>
          <div className="account-actions">{vault && app && pickItem(uiText('選擇 Asana 個人存取權杖'))}{setup}</div>
        </SettingRow>}
        after={<>{!connecting?.accountId && codeForm && <div data-part="settings-plate">{codeForm}</div>}{appForm}{children}</>}
      >{!account && warnings}</ConnectionList>
    </Activity>
    {account && row && <ConnectionDetail title="Asana" name={row.name} state={row.state} attention={row.attention}
      onBack={nav.back} alerts={warnings}
      remove={data.supported.oauth && account.connected && <>
        <Button variant="secondary" disabled={lock} aria-disabled={busy || undefined} onClick={() => setConfirmDisconnect(account.id)}>{uiText("中斷連線")}</Button>
        <small>{uiText("中斷後這個帳號的規則停止同步，已匯入的任務保留。")}</small>
        {confirmDisconnect === account.id && <Dialog onEscape={() => setConfirmDisconnect(null)} className="confirm" role="alertdialog" aria-labelledby="as-disconnect">
          <strong id="as-disconnect">{msg`中斷「${row.name}」？`}</strong>
          <p className="hint">{uiText("中斷後這個帳號的規則停止同步，已匯入的任務保留。之後可以重新連結。")}</p>
          <div className="actions">
            <Button onClick={() => setConfirmDisconnect(null)}>{uiText("取消")}</Button>
            <Button variant="danger" disabled={lock} aria-disabled={busy || undefined} onClick={() => void disconnect(account.id)}>{uiText("中斷連線")}</Button>
          </div>
        </Dialog>}
      </>}>
      <SettingsSection title={uiText('帳號設定')}>
        {row.project && <p>{row.project}</p>}
        {account.credential && <p>{credentialLabel(account.credential)}</p>}
        {data.supported.oauth && (connecting?.accountId === account.id ? codeForm : <div className="account-actions">
          {vault && pickItem(account.kind !== 'vault' ? uiText('改用保管庫項目') : account.connected ? uiText('更換保管庫項目') : uiText('選擇保管庫項目'), account.id)}
          {(account.kind !== 'vault' || !account.connected) && app && <Button disabled={lock} aria-disabled={busy || undefined} onClick={() => void connect(account.id)}>{uiText("重新連接")}</Button>}
        </div>)}
      </SettingsSection>
      {detail(account)}
    </ConnectionDetail>}
  </>
}
