import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../view-ui/Controls'
import { QuotaProperties } from './QuotaProperties'
import { useEffect, useRef, useState } from 'react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import type { QuotaSettings } from '../src/shared/contracts/system'
import { quotaSettingsPatch, validateQuotaSettings, type QuotaSettingsUpdate } from '../src/shared/quota'
import type { ViewClient } from './bridge'
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
// Shared by the settings forms. A failed, uncertain write retains its
// receipt and payload; retry cannot accidentally submit a different operation.
type SettingsHost = ViewClient
function useSettings<T, Input = T>(client: SettingsHost, read: string, write: string) {
  const [value, setValue] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [saved, setSaved] = useState(false)
  const [retry, setRetry] = useState(0)
  const [uncertain, setUncertain] = useState(false)
  const revision = useRef(0)
  const locked = useRef(false)
  const pending = useRef<{ id: string; value: Input } | null>(null)
  useEffect(() => {
    const token = ++revision.current
    setBusy(true); setValue(null); setError(''); setSaved(false)
    pending.current = null; locked.current = false; setUncertain(false)
    void client.call<T>(read).then(result => { if (token === revision.current) setValue(result) })
      .catch(error => { if (token === revision.current) setError(message(error)) })
      .finally(() => { if (token === revision.current) setBusy(false) })
    return () => { ++revision.current }
  }, [client, read, retry])
  async function save(next: Input) {
    if (locked.current) return
    locked.current = true
    const token = ++revision.current
    const request = pending.current ?? { id: crypto.randomUUID(), value: next }
    pending.current = request
    setBusy(true); setError(''); setSaved(false)
    try {
      const result = await client.call<T>(write, request.value, request.id)
      if (token === revision.current) { setValue(result); setSaved(true); setUncertain(false); pending.current = null }
    } catch (error) {
      if (token === revision.current) {
        const unknown = !(error instanceof Error && 'definitive' in error && error.definitive === true)
        setUncertain(unknown); if (!unknown) pending.current = null
        setError(message(error))
      }
    } finally { if (token === revision.current) { locked.current = false; setBusy(false) } }
  }
  const feedback = <>
    {error && <p className="mobile-error" role="alert">{error}</p>}
    {uncertain && <><p>{uiText("主機可能已收到變更。請重試確認結果。")}</p><Button disabled={busy} onClick={() => pending.current && void save(pending.current.value)}>{uiText("確認上次變更")}</Button></>}
    {!value && !busy && <Button onClick={() => setRetry(value => value + 1)}>{uiText("重試讀取")}</Button>}
    {busy && !value ? <LoadingSkeleton label={uiText("設定")}/> : (busy || saved) && <p className="page-subtitle" role="status">{busy ? uiText('正在儲存…') : uiText('已儲存')}</p>}
  </>
  return { value, busy: busy || uncertain, save, feedback }
}
export function MobileQuotaPreferences({ client }: { client: ViewClient }) {
  useUiLocale()
  const settings = useSettings<QuotaSettings, QuotaSettingsUpdate>(client, 'system.quotaSettings', 'system.saveQuotaSettings')
  const { value } = settings
  return <section className="mobile-stack mobile-settings-section">
    {value && <>
      <QuotaProperties value={value} disabled={settings.busy} save={patch => {
        const keys = Object.keys(patch) as (keyof QuotaSettings)[]
        void settings.save(quotaSettingsPatch(validateQuotaSettings({ ...value, ...patch }), keys))
      }}/>
      <p className="page-subtitle">{uiText("每 5 分鐘檢查週額度，每個帳號、週期與規則提醒一次。請在「工作通知」啟用手機推播。")}</p>
    </>}
    {settings.feedback}
  </section>
}
