import { getLocale, msg, t as uiText, useLocale as useUiLocale } from '../messages'
import { SettingsPage, SettingsSection } from '../../../view-ui/Settings'
import { Pressable, Button } from '../../../view-ui/Controls'
import { EmptyState, SettingRow } from '../../../view-ui/Layout'
import { PropertyBar, PropertySelect } from '../../../view-ui/Properties'
import { ChevronRight, HardDrive } from 'lucide-react'
import type { ViewBridge } from './bridge'
import type { DiskCleanupRecord } from './contracts'
import { LoadingSkeleton } from './LoadingSkeleton'
import { useDiskSettings } from './useDiskSettings'
import './disk-cleanup.css'

const date = (timestamp: number) => new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(timestamp)

function diskRecordResult(record: DiskCleanupRecord): string {
  if (record.status === 'open') return record.chatWait ? uiText('在等可用帳號') : record.chatFailed ? uiText('對話失敗，需要查看') : uiText('進行中')
  if (record.outcome === 'freed') return msg`釋出 ${((record.freedBytes ?? 0) / 1e9).toFixed(1)} GB`
  if (record.outcome === 'below_threshold') return msg`使用率降到 ${Math.round(record.finalUsedPercent ?? record.usedPercent)}%`
  if (record.outcome === 'canceled') return uiText('已取消')
  if (record.outcome === 'deleted') return uiText('已刪除')
  return uiText('沒有釋出空間')
}
export function DiskCleanupSettings({ view }: { view: ViewBridge }) {
  useUiLocale()
  const settings = useDiskSettings(view)
  const { status, active, writing, uncertain, lockedLook, readError, staleError, writeError } = settings
  return <SettingsPage title={uiText("磁碟清理")} className="disk-cleanup" aria-label={uiText("磁碟清理設定")} aria-busy={!status && !readError} inert={!active || undefined}>
    {status?.available === false && <p className="page-subtitle">{uiText("請先在主機啟用磁碟清理擴充。")}</p>}
    {status && status.available !== false && <>
      <SettingsSection title={uiText("磁碟空間")} action={<PropertyBar name={uiText("磁碟清理")}><PropertySelect name={uiText("自動清理")} Icon={HardDrive} prefix={uiText("自動清理")} value={status.enabled ? 'on' : 'off'} isDisabled={lockedLook || uncertain}
        options={[{ value: 'on', label: uiText('開啟') }, { value: 'off', label: uiText('關閉') }]}
        onChange={value => { if (!writing && !uncertain) void settings.save(value === 'on') }}/></PropertyBar>}>
      <div className="disk-usage">
        <p className="page-subtitle">{status.lastSample
        ? msg`目前使用率 ${Math.round(status.lastSample.usedPercent)}%，剩 ${(status.lastSample.availableBytes / 1e9).toFixed(1)} GB · ${date(status.lastSample.at)} 量測`
        : uiText('尚未量測')}</p>
      <p className="page-subtitle" role="status">{writing ? uiText('正在儲存…') : settings.saved ? uiText('已儲存') : ''}</p>
      </div>
      </SettingsSection>
      <SettingsSection title={uiText("最近紀錄")}>
      {status.records.length ? <div className="mobile-settings-topic-list">{status.records.map(record => {
        const title = record.kind === 'notice'
          ? record.outcome === 'cap' ? uiText('已通知：今日次數已滿') : record.outcome === 'waiting_account' ? uiText('已通知：在等可用帳號') : uiText('已通知：清理沒有釋出空間')
          : msg`開清理任務 · ${Math.round(record.usedPercent)}%`
        const content = <><span className="mobile-settings-topic-copy">
          <strong>{title}{record.simulated ? uiText('（模擬）') : ''}</strong>
          <small>{date(record.triggeredAt)}{record.kind === 'task' ? ` · ${diskRecordResult(record)}` : ''}</small>
        </span>{record.taskId && <ChevronRight size={16} aria-hidden="true"/>}</>
        return record.taskId
          ? <Pressable className="mobile-settings-topic" key={record.id} onClick={() => view.emit('openTask', record.taskId)}>{content}</Pressable>
          : <SettingRow className="mobile-settings-topic" key={record.id}>{content}</SettingRow>
      })}</div> : <EmptyState className="page-subtitle">{uiText("還沒有觸發過")}</EmptyState>}
      </SettingsSection>
    </>}
    {!status && (readError
      ? <><p className="mobile-error" role="alert">{uiText("讀不到磁碟清理設定：")}{readError}</p><Button type="button" onClick={settings.retryRead}>{uiText("重試讀取")}</Button></>
      : <LoadingSkeleton label={uiText("磁碟清理設定")}/>)}
    {staleError && <p className="mobile-error" role="alert">{uiText("最新磁碟清理資料讀取失敗，顯示的是上次結果：")}{staleError}</p>}
    {writeError && <p className="mobile-error" role="alert">{writeError}</p>}
    {uncertain && <>
      <p className="page-subtitle">{uiText("主機可能已收到變更。請重試確認結果。")}</p>
      <Button type="button" disabled={writing} onClick={settings.retryWrite}>{uiText("確認上次變更")}</Button>
    </>}
  </SettingsPage>
}
