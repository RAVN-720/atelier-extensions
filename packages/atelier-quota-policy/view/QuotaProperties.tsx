import { Bell, BellOff, Clock3, Percent, Zap } from 'lucide-react'
import { PropertyNumber, PropertyBar, PropertySelect } from '../../../view-ui/Properties'
import type { QuotaSettings } from '../src/shared/contracts/system'
import { QUOTA_SPRINT_AUTO_KEYS } from '../src/shared/quota'
import { SettingsSection } from './settings-parts'

const rules = [
  { enabled: 'lowUsageEnabled', percent: 'lowUsagePercent', title: '低用量提醒', label: '已使用低於' },
  { enabled: 'lowRemainingEnabled', percent: 'lowRemainingPercent', title: '低剩餘提醒', label: '剩餘低於' },
  { enabled: 'surplusEnabled', percent: 'surplusPercent', title: '期末剩餘提醒', label: '剩餘高於' }
] as const
const options = [{ value: 'on', label: '開啟' }, { value: 'off', label: '關閉' }]

/** Desktop and mobile write exactly one setting per gesture. Each keeps its own transport and retry policy. */
export function QuotaProperties({ value, disabled, save }: {
  value: QuotaSettings; disabled?: boolean; save: (patch: Partial<QuotaSettings>) => void
}) {
  return <div className="quota-properties">
    <SettingsSection title="重置前 4 小時自動衝刺">
      <PropertyBar name="自動衝刺">
        {QUOTA_SPRINT_AUTO_KEYS.map(key => {
          const provider = key === 'sprintAutoCodexEnabled' ? 'Codex' : 'Claude'
          return <PropertySelect key={key} Icon={Zap} name={provider + ' 重置前 4 小時自動衝刺'} prefix={provider}
            value={value[key] ? 'on' : 'off'} options={options} isDisabled={disabled} onChange={next => save({ [key]: next === 'on' })}/>
        })}
      </PropertyBar>
    </SettingsSection>
    <SettingsSection title="提醒">
      {rules.map(rule => <PropertyBar key={rule.enabled} name={rule.title}>
        <PropertySelect name={rule.title} prefix={rule.title} Icon={value[rule.enabled] ? Bell : BellOff}
          value={value[rule.enabled] ? 'on' : 'off'} options={options} isDisabled={disabled}
          onChange={next => save({ [rule.enabled]: next === 'on' })}/>
        <PropertyNumber Icon={Percent} name={rule.label + '（%）'} display={`${rule.label} ${value[rule.percent]}%`} value={value[rule.percent]} max={100} disabled={disabled} onCommit={next => save({ [rule.percent]: next })}/>
      </PropertyBar>)}
      <PropertyBar name="提醒時間">
        <PropertyNumber Icon={Clock3} name="重設前幾小時提醒" display={`重設前 ${value.leadHours} 小時`} value={value.leadHours} max={168} disabled={disabled} onCommit={leadHours => save({ leadHours })}/>
      </PropertyBar>
    </SettingsSection>
  </div>
}
