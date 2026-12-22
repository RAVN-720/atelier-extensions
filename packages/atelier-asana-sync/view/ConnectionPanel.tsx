import { t as uiText, useLocale as useUiLocale } from '../messages'
import { Pressable, Input } from '../../../view-ui/Controls'
import { List, ListItem } from '../../../view-ui/Layout'
import { CredentialButton, credentialLabel } from '../../../view-ui/CredentialButton'
import { Dialog } from '../../../view-ui/Overlay'
import { SelectField } from '../../../view-ui/SelectField'
import { useState } from 'react'
import type { Account } from './contracts'
import { accountLabel } from './rule-model'
import type { AsanaSync } from './useAsanaSync'

const SCOPES = 'users:read workspaces:read projects:read tasks:read tasks:write'

function accountStatus(account: Account): string {
  if (!account.connected) return uiText('已中斷連結')
  if (account.needsReconnect) return uiText('需要重新連結')
  return uiText('已連結')
}

/**
 * An account connects through a vault item with its personal access token, or
 * over OAuth in three steps: the admin's Asana app, Asana's consent page in the
 * browser, then the code Asana shows pasted back here.
 */
export function ConnectionPanel({ sync, onClose }: { sync: AsanaSync; onClose: () => void }) {
  useUiLocale()
  const data = sync.data!
  const { app, accounts } = data
  const vault = Boolean(data.supported.vault)
  const [editingApp, setEditingApp] = useState(!app && !vault)
  const [pickError, setPickError] = useState<string | null>(null)
  const [clientId, setClientId] = useState(app?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [scopeMode, setScopeMode] = useState<'scoped' | 'full'>(app?.scopeMode ?? 'scoped')
  const [connecting, setConnecting] = useState<{ accountId: string | null } | null>(null)
  const [code, setCode] = useState('')
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null)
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
    sync.openExternal(result.url)
    setCode('')
    setConnecting({ accountId })
  }
  const finish = async () => {
    if (busy) return
    if (await sync.write('finishConnect', { code })) { setConnecting(null); setCode('') }
  }
  const pickItem = (label: string, accountId?: string, className = 'as-btn') => <CredentialButton title={uiText("選擇 Asana 個人存取權杖")} className={className}
    disabled={lock} aria-disabled={busy || undefined} onError={setPickError}
    onPick={async (item: { id: string }) => {
      setPickError(null)
      if (await sync.write('connectItem', { credential: item.id, ...(accountId ? { accountId } : {}) })) setConnecting(null)
    }}>{label}</CredentialButton>
  const disconnect = async (accountId: string) => {
    if (busy) return
    if (await sync.write('disconnect', { accountId })) setConfirmDisconnect(null)
  }

  if (!data.supported.oauth) return <section className="connection" aria-labelledby="as-connection">
    <div className="as-split"><h2 id="as-connection">{uiText("Asana 連線")}</h2><Pressable type="button" className="as-link" onClick={onClose}>{uiText("關閉")}</Pressable></div>
    <p className="hint">{uiText("這版 Atelier 不支援在設定頁連結 Asana，請先更新 Atelier。")}</p>
  </section>

  return <section className="connection" aria-labelledby="as-connection">
    <div className="as-split"><h2 id="as-connection">{uiText("Asana 連線")}</h2><Pressable type="button" className="as-link" onClick={onClose}>{uiText("關閉")}</Pressable></div>
    {pickError && <p className="as-error" role="alert">{pickError}</p>}
    {accounts.length > 0 && <List className="accounts">
      {accounts.map(account => <ListItem key={account.id}>
        <div className="as-split">
          <span className="account-text">
            <strong>{accountLabel(account)}</strong>
            <small>{[account.email, credentialLabel(account.credential), accountStatus(account)].filter(Boolean).join(' · ')}</small>
          </span>
          <span className="account-actions">
            {vault && pickItem(account.kind !== 'vault' ? uiText('改用保管庫項目') : account.connected ? uiText('更換保管庫項目') : uiText('選擇保管庫項目'), account.id)}
            {(account.kind !== 'vault' || !account.connected) && (app || !vault) && <Pressable type="button" className="as-btn" disabled={lock || !app} aria-disabled={busy || undefined} onClick={() => void connect(account.id)}>{uiText("重新連結")}</Pressable>}
            {account.connected && <Pressable type="button" className="as-btn" disabled={lock} aria-disabled={busy || undefined} onClick={() => setConfirmDisconnect(account.id)}>{uiText("中斷連結")}</Pressable>}
          </span>
        </div>
        {account.connected && confirmDisconnect !== account.id && <p className="hint">{uiText("中斷後這個帳號的規則停止同步，已匯入的任務保留。")}</p>}
        {confirmDisconnect === account.id && <Dialog onEscape={() => setConfirmDisconnect(null)} className="confirm" role="alertdialog" aria-labelledby={`disconnect-${account.id}`}>
          <strong id={`disconnect-${account.id}`}>{uiText("中斷「")}{accountLabel(account)}」？</strong>
          <p className="hint">{uiText("中斷後這個帳號的規則停止同步，已匯入的任務保留。之後可以重新連結。")}</p>
          <div className="actions">
            <Pressable type="button" className="as-btn" onClick={() => setConfirmDisconnect(null)}>{uiText("取消")}</Pressable>
            <Pressable type="button" className="as-btn danger" disabled={lock} aria-disabled={busy || undefined} onClick={() => void disconnect(account.id)}>{uiText("中斷連結")}</Pressable>
          </div>
        </Dialog>}
      </ListItem>)}
    </List>}

    {connecting ? <div className="connect-code">
      <p className="hint">{uiText("已在瀏覽器開啟 Asana 授權頁。同意後，Asana 會顯示一組授權碼。")}</p>
      <label>{uiText("貼上 Asana 顯示的授權碼")}
        <Input type="text" value={code} autoFocus autoComplete="off" spellCheck={false} onChange={event => setCode(event.currentTarget.value)}/>
      </label>
      <div className="actions">
        <Pressable type="button" className="as-btn" onClick={() => setConnecting(null)}>{uiText("取消")}</Pressable>
        <Pressable type="button" className="as-btn primary" disabled={lock || !code.trim()} aria-disabled={busy || undefined} onClick={() => void finish()}>{uiText("完成連結")}</Pressable>
      </div>
    </div> : !editingApp && <div className="actions">
      <Pressable type="button" className="as-btn" onClick={() => setEditingApp(true)}>{app ? uiText('變更應用程式設定') : uiText('設定 Asana 應用程式')}</Pressable>
      {app && <Pressable type="button" className={vault ? 'as-btn' : 'as-btn primary'} disabled={lock} aria-disabled={busy || undefined} onClick={() => void connect(null)}>
        {vault ? uiText('用 Asana 登入連結') : accounts.length ? uiText('新增 Asana 帳號') : uiText('連結 Asana')}
      </Pressable>}
      {vault && pickItem(uiText('用保管庫項目連結'), undefined, 'as-btn primary')}
    </div>}

    {editingApp && !connecting && <form className="app-form" onSubmit={event => { event.preventDefault(); void saveApp() }}>
      <h3>{uiText("Asana 應用程式")}</h3>
      <p className="hint">{uiText("在 Asana 開發者主控台建立應用程式，重新導向網址填「")}{data.redirectUri}{uiText("」，權限選「")}{SCOPES}」。</p>
      <div className="fields">
        <label>{uiText("用戶端 ID")}
          <Input type="text" value={clientId} autoComplete="off" spellCheck={false} onChange={event => setClientId(event.currentTarget.value)}/>
        </label>
        <label>{uiText("用戶端密鑰")}
          <Input type="password" value={clientSecret} autoComplete="off" placeholder={app ? uiText('留空沿用已儲存的密鑰') : ''} onChange={event => setClientSecret(event.currentTarget.value)}/>
        </label>
        <SelectField label={uiText("授權範圍")} value={scopeMode} onChange={value => setScopeMode(value === 'full' ? 'full' : 'scoped')}
          options={[{ value: 'scoped', label: uiText('指定權限（新應用程式）') }, { value: 'full', label: uiText('完整權限（舊應用程式）') }]}/>
      </div>
      <div className="actions">
        {(app || vault) && <Pressable type="button" className="as-btn" onClick={() => { setEditingApp(false); setClientId(app?.clientId ?? ''); setClientSecret(''); setScopeMode(app?.scopeMode ?? 'scoped') }}>{uiText("取消")}</Pressable>}
        <Pressable type="submit" className="as-btn primary" disabled={lock || !clientId.trim()} aria-disabled={busy || undefined}>{uiText("儲存應用程式設定")}</Pressable>
      </div>
    </form>}
  </section>
}
