import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Clock3, Gauge, Hourglass, TrendingDown, Zap } from 'lucide-react'
import { Switch } from '../../../view-ui/Switch'
import { PropertyNumber } from '../../../view-ui/Properties'
import type { QuotaSettings } from '../src/shared/contracts/system'
import { QUOTA_SPRINT_AUTO_KEYS } from '../src/shared/quota'
import { SettingsSection } from './settings-parts'

const rules = [
  { enabled: 'lowRemainingEnabled', percent: 'lowRemainingPercent', get title() { return uiText('額度快用完') }, get label() { return uiText('剩餘低於') }, Icon: TrendingDown },
  { enabled: 'lowUsageEnabled', percent: 'lowUsagePercent', get title() { return uiText('用量偏低') }, get label() { return uiText('已使用低於') }, Icon: Gauge },
  { enabled: 'surplusEnabled', percent: 'surplusPercent', get title() { return uiText('重設前還有額度') }, get label() { return uiText('剩餘高於') }, Icon: Hourglass }
] as const

/** Desktop and mobile write exactly one setting per gesture. Each keeps its own transport and retry policy. */
export function QuotaProperties({ value, disabled, save }: {
  value: QuotaSettings; disabled?: boolean; save: (patch: Partial<QuotaSettings>) => void
}) {
  useUiLocale()
  return <div className="quota-properties" data-part="quota-preferences">
    <SettingsSection title={uiText("週額度提醒")}>
      <div className="set-plate" data-part="settings-list">
        {rules.map(({ enabled, percent, title, label, Icon }) => <div className="quota-rule" key={enabled} role="group" aria-label={title}>
          <strong>{title}</strong>
          <div className="quota-conditions">
            {enabled === 'surplusEnabled' && <PropertyNumber Icon={Clock3} name={uiText("重設前幾小時提醒")} display={msg`重設前 ${value.leadHours} 小時`} value={value.leadHours} max={168} disabled={disabled} onCommit={leadHours => save({ leadHours })}/>}
            <PropertyNumber Icon={Icon} name={label + '（%）'} display={`${label} ${value[percent]}%`} value={value[percent]} max={100} disabled={disabled} onCommit={next => save({ [percent]: next })}/>
          </div>
          <Switch aria-label={title} checked={value[enabled]} disabled={disabled} onClick={() => save({ [enabled]: !value[enabled] })}/>
        </div>)}
      </div>
    </SettingsSection>
    <SettingsSection title={uiText("重置前 4 小時自動衝刺")}>
      <div className="set-plate quota-providers" data-part="settings-list">
        {QUOTA_SPRINT_AUTO_KEYS.map(key => {
          const provider = key === 'sprintAutoCodexEnabled' ? 'Codex' : 'Claude'
          return <div className="quota-provider" key={key}>
            <Zap size={16} aria-hidden="true"/><strong>{provider}</strong>
            <Switch aria-label={provider + uiText(' 重置前 4 小時自動衝刺')} checked={value[key]} disabled={disabled} onClick={() => save({ [key]: !value[key] })}/>
          </div>
        })}
      </div>
    </SettingsSection>
  </div>
}
