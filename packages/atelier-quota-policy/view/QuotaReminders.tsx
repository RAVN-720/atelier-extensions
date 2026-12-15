import { SettingRow } from '../../../view-ui/Layout'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SelectField } from './ui/SelectField'
import { TextField } from './ui/TextField'
import { noResourceSubscription, useRefreshResource } from './useRefreshResource'
import { QUOTA_SPRINT_AUTO_KEYS, quotaSettingsPatch, validateQuotaSettings } from '../src/shared/quota'
import type { QuotaSettings } from '../src/shared/contracts/system'
import type { ViewClient as WorkspaceClient } from './bridge'
import { errorText, FirstRead, Notice, SettingsSection } from './settings-parts'

export const QUOTA_RULES = [
  { enabled: 'lowUsageEnabled', percent: 'lowUsagePercent', title: '低用量提醒', label: '已使用低於（%）' },
  { enabled: 'lowRemainingEnabled', percent: 'lowRemainingPercent', title: '低剩餘提醒', label: '剩餘低於（%）' },
  { enabled: 'surplusEnabled', percent: 'surplusPercent', title: '期末剩餘提醒', label: '剩餘高於（%）' }
] as const
const onOff = [{ value: 'on', label: '開啟' }, { value: 'off', label: '關閉' }]
type NumberKey = typeof QUOTA_RULES[number]['percent'] | 'leadHours'

/** Every change saves itself; the page keeps the last confirmed values. */
export function QuotaReminders({ client }: { client: WorkspaceClient }) {
  const read = useCallback(() => client.call<QuotaSettings>('system.quotaSettings'), [client])
  const { value, error, refresh, commit } = useRefreshResource(read, noResourceSubscription, true, null, { scope: client, key: 'quotaSettings' })
  const [failed, setFailed] = useState<{ reason: string; retry: () => void } | null>(null)
  const sending = useRef(Promise.resolve())
  const [pending, setPending] = useState<Partial<QuotaSettings>>({})
  const save = (patch: Partial<QuotaSettings>) => {
    setPending(current => ({ ...current, ...patch }))
    sending.current = sending.current.then(async () => {
      try {
        const keys = Object.keys(patch) as Array<keyof QuotaSettings>
        const saved = await client.call<QuotaSettings>('system.saveQuotaSettings', quotaSettingsPatch(validateQuotaSettings({ ...value!, ...patch }), keys as never), crypto.randomUUID())
        commit(() => saved)
        setFailed(null)
      } catch (failure) { setFailed({ reason: errorText(failure), retry: () => save(patch) }) }
      finally { setPending(current => Object.fromEntries(Object.entries(current).filter(([key, item]) => patch[key as keyof QuotaSettings] !== item))) }
    })
  }
  if (!value) return error ? <Notice tone="bad" onRetry={refresh}>{`讀不到額度提醒：${error}`}</Notice> : <FirstRead label="額度提醒"/>
  const shown = { ...value, ...pending }
  const number = (key: NumberKey, label: string) => <NumberField key={key} label={label} value={shown[key]} onCommit={next => save({ [key]: next })}/>
  return <>
    {failed && <Notice tone="bad" onRetry={failed.retry}>{`額度提醒沒有存到：${failed.reason}`}</Notice>}
    <SettingsSection title="自動衝刺"><div className="set-plate">{QUOTA_SPRINT_AUTO_KEYS.map(key => {
      const label = `${key === 'sprintAutoCodexEnabled' ? 'Codex' : 'Claude'} 重置前 4 小時自動衝刺`
      return <SettingRow key={key} className="set-row" data-slim="" label={label}><SelectField aria-label={label} value={shown[key] ? 'on' : 'off'} options={onOff} onChange={next => save({ [key]: next === 'on' })}/></SettingRow>
    })}</div></SettingsSection>
    <SettingsSection title="提醒"><div className="set-plate">
      {QUOTA_RULES.map(rule => <SettingRow key={rule.enabled} className="set-row" data-slim="" label={`${rule.title}：${rule.label}`}>
        {number(rule.percent, `${rule.title}：${rule.label}`)}
        <SelectField aria-label={rule.title} value={shown[rule.enabled] ? 'on' : 'off'} options={onOff} onChange={next => save({ [rule.enabled]: next === 'on' })}/></SettingRow>)}
      <SettingRow className="set-row" data-slim="" label="重設前幾小時提醒">{number('leadHours', '重設前幾小時提醒')}</SettingRow>
    </div></SettingsSection>
  </>
}

/** Saved when it is left or on Enter; what is not a number goes back to the saved value. */
function NumberField({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => setDraft(null), [value])
  const commit = () => {
    const next = draft === null || !draft.trim() ? NaN : Number(draft)
    if (Number.isFinite(next) && next !== value) onCommit(next)
    else setDraft(null)
  }
  return <TextField className="set-number" aria-label={label} inputMode="decimal" value={draft ?? String(value)} onChange={setDraft} onBlur={commit}
    onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); commit() } }}/>
}
