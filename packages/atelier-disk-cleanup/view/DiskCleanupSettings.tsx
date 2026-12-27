import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { SettingsPage, SettingsSection } from '../../../view-ui/Settings'
import { Pressable, Button } from '../../../view-ui/Controls'
import { SettingRow } from '../../../view-ui/Layout'
import { Switch } from '../../../view-ui/Switch'
import { ChevronRight } from 'lucide-react'
import type { ExternalViewBridge as ViewBridge } from '../../../view-ui/bridge'
import type { DiskCleanupRecord, DiskCleanupStatus } from '../src/host'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { useSettings } from '../../../tools/view-reads/settings'
import '../../../view-ui/connections.css'
import './disk-cleanup.css'

const nextId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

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
  const settings = useSettings<DiskCleanupStatus>(view, 'disk', 'diskCleanup.status', nextId)
  const writing = !!settings.writing
  const { data: status, active, uncertain, lockedLook, readError, staleError, writeError } = settings
  return <SettingsPage title={uiText("磁碟清理")} className="disk-cleanup" aria-label={uiText("磁碟清理設定")} aria-busy={!status && !readError} inert={!active || undefined}>
    {status?.available === false && <p className="page-subtitle">{uiText("請先在主機啟用磁碟清理擴充。")}</p>}
    {status && status.available !== false && <>
      <SettingsSection title={uiText("磁碟空間")}>
        <SettingRow label={uiText("自動清理")}>
          <Switch checked={status.enabled} aria-label={uiText("自動清理")} disabled={lockedLook || uncertain}
            onClick={() => { if (!writing && !uncertain) void settings.send('diskCleanup.saveSettings', { enabled: !status.enabled }) }}/>
        </SettingRow>
        {status.lastSample && <SettingRow label={uiText("使用率")}>
          <span data-part="setting-value">{msg`${Math.round(status.lastSample.usedPercent)}%，剩 ${(status.lastSample.availableBytes / 1e9).toFixed(1)} GB · ${date(status.lastSample.at)} 量測`}</span>
        </SettingRow>}
        {(writing || settings.saved) && <small role="status">{writing ? uiText('正在儲存…') : uiText('已儲存')}</small>}
      </SettingsSection>
      {status.records.length > 0 && <SettingsSection title={uiText("最近紀錄")}>
        <ul role="list">{status.records.map(record => {
          const title = record.kind === 'notice'
            ? record.outcome === 'cap' ? uiText('已通知：今日次數已滿') : record.outcome === 'waiting_account' ? uiText('已通知：在等可用帳號') : uiText('已通知：清理沒有釋出空間')
            : msg`開清理任務 · ${Math.round(record.usedPercent)}%`
          const content = <><span data-part="connection-row-text">
            <strong>{title}{record.simulated ? uiText('（模擬）') : ''}</strong>
            <small>{date(record.triggeredAt)}{record.kind === 'task' ? ` · ${diskRecordResult(record)}` : ''}</small>
          </span>{record.taskId && <ChevronRight size={18} aria-hidden="true"/>}</>
          return <li key={record.id}>{record.taskId
            ? <Pressable data-part="connection-row" onClick={() => view.emit('openTask', record.taskId)}>{content}</Pressable>
            : <div data-part="connection-row">{content}</div>}</li>
        })}</ul>
      </SettingsSection>}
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
