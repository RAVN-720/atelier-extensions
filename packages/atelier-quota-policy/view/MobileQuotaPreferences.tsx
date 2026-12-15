import { Button } from '../../../view-ui/Controls'
import { SettingRow } from '../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import { LoadingSkeleton } from './LoadingSkeleton'
import { TextField } from './ui/TextField'
import { SelectField } from './ui/SelectField'
import type { QuotaSettings } from '../src/shared/contracts/system'
import { QUOTA_SPRINT_AUTO_KEYS, QUOTA_NOTIFICATION_KEYS, quotaSettingsPatch, validateQuotaSettings, type QuotaSettingsUpdate } from '../src/shared/quota'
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
    {uncertain && <><p>主機可能已收到變更。請重試確認結果。</p><Button disabled={busy} onClick={() => pending.current && void save(pending.current.value)}>確認上次變更</Button></>}
    {!value && !busy && <Button onClick={() => setRetry(value => value + 1)}>重試讀取</Button>}
    {busy && !value ? <LoadingSkeleton label="設定"/> : (busy || saved) && <p className="page-subtitle" role="status">{busy ? '正在儲存…' : '已儲存'}</p>}
  </>
  return { value, setValue, busy: busy || uncertain, save, feedback }
}
export function MobileQuotaPreferences({ client }: { client: ViewClient }) {
  const settings = useSettings<QuotaSettings, QuotaSettingsUpdate>(client, 'system.quotaSettings', 'system.saveQuotaSettings')
  return <section className="mobile-stack mobile-settings-section">{settings.value && <QuotaForm key={JSON.stringify(settings.value)} initial={settings.value} disabled={settings.busy} save={settings.save}/>} {settings.feedback}</section>
}
const rules = [
  { enabled: 'lowUsageEnabled', percent: 'lowUsagePercent', title: '低用量提醒', label: '已使用低於（%）' },
  { enabled: 'lowRemainingEnabled', percent: 'lowRemainingPercent', title: '低剩餘提醒', label: '剩餘低於（%）' },
  { enabled: 'surplusEnabled', percent: 'surplusPercent', title: '期末剩餘提醒', label: '剩餘高於（%）' }
] as const
function QuotaForm({ initial, disabled, save }: { initial: QuotaSettings; disabled: boolean; save: (value: QuotaSettingsUpdate) => Promise<void> }) {
  const [value, setValue] = useState(initial)
  const [numbers, setNumbers] = useState({ lowUsagePercent: String(initial.lowUsagePercent), lowRemainingPercent: String(initial.lowRemainingPercent), surplusPercent: String(initial.surplusPercent), leadHours: String(initial.leadHours) })
  const [error, setError] = useState('')
  return <form className="mobile-stack" onSubmit={event => {
    event.preventDefault(); setError('')
    try {
      if (Object.values(numbers).some(number => !number.trim())) throw new Error('請填入所有門檻數值。')
      const next = validateQuotaSettings({ ...value, ...Object.fromEntries(Object.entries(numbers).map(([key, number]) => [key, Number(number)])) })
      void save(quotaSettingsPatch(next, [...QUOTA_NOTIFICATION_KEYS, ...QUOTA_SPRINT_AUTO_KEYS.filter(key => next[key] !== initial[key])]))
    } catch (error) { setError(message(error)) }
  }}>
    <p className="page-subtitle">每 5 分鐘檢查週額度，每個帳號、週期與規則提醒一次。請在「工作通知」啟用手機推播。</p>
    {QUOTA_SPRINT_AUTO_KEYS.map(key => <SelectField key={key} label={`${key === 'sprintAutoCodexEnabled' ? 'Codex' : 'Claude'} 重置前 4 小時自動衝刺`} value={value[key] ? 'on' : 'off'} isDisabled={disabled} options={[{ value: 'on', label: '開啟' }, { value: 'off', label: '關閉' }]} onChange={next => setValue({ ...value, [key]: next === 'on' })}/>)}
    {rules.map(rule => <SettingRow className="mobile-quota-rule" key={rule.enabled}><SelectField label={rule.title} value={value[rule.enabled] ? 'on' : 'off'} isDisabled={disabled} options={[{ value: 'on', label: '開啟' }, { value: 'off', label: '關閉' }]} onChange={next => setValue({ ...value, [rule.enabled]: next === 'on' })}/><TextField label={rule.label} inputMode="decimal" value={numbers[rule.percent]} isDisabled={disabled} onChange={next => setNumbers({ ...numbers, [rule.percent]: next })}/></SettingRow>)}
    <TextField label="重設前幾小時提醒（0–168）" inputMode="decimal" value={numbers.leadHours} isDisabled={disabled} onChange={leadHours => setNumbers({ ...numbers, leadHours })}/>
    {error && <p className="mobile-error" role="alert">{error}</p>}
    <Button variant="primary" disabled={disabled} type="submit">儲存額度提醒</Button>
  </form>
}
