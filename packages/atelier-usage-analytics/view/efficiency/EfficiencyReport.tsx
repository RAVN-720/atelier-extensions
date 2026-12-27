import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Gauge } from 'lucide-react'
import { Button } from '../../../../view-ui/Controls'
import { EmptyState } from '../../../../view-ui/Layout'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { LoadingSkeleton } from '../../../../view-ui/LoadingSkeleton'
import { AccountName, accountLabel, type ProviderAccountList } from '../accounts'
import type { ViewBridge, ViewState } from '../../../../view-ui/bridge'
import { useSustainedText } from '../../../../view-ui/useSustainedText'
import { useViewResource } from '../../../../tools/view-reads/resource'
import type { EfficiencyDays, EfficiencyDimension } from '@atelier-shared/contracts/efficiency'
import type { Report } from '../../src/efficiency/report'
import { DeliveryTrend } from './DeliveryTrend'
import { CalibrationReport } from './CalibrationReport'
import { share, tokens, trim } from './format'
export { share, tokens } from './format'
import '../dashboard.css'
import './efficiency-report.css'

const WINDOWS: Array<{ days: EfficiencyDays; label: string }> = [{ days: 7, get label() { return uiText('7 天') } }, { days: 14, get label() { return uiText('14 天') } }, { days: 30, get label() { return uiText('30 天') } }]
const DIMENSIONS: Array<{ id: EfficiencyDimension; label: string }> = [{ id: 'tier', get label() { return uiText('大小') } }, { id: 'lane', get label() { return uiText('帳號') } }, { id: 'model', get label() { return uiText('模型') } }, { id: 'project', get label() { return uiText('專案') } }]
const REASON_LABEL: Record<string, string> = { get ledger_pending() { return uiText('等待完成歸屬比對') }, get temp_dir() { return uiText('暫存資料夾') }, get missing_attribution() { return uiText('缺少歷史歸屬') }, get no_atelier_run() { return uiText('找不到對應執行') }, get before_first_run() { return uiText('早於首次執行') } }
const ACCOUNT_ID = /^(?:codex1|codex2|claude|(?:codex|claude)-[0-9a-f]{8})$/
const isAccountId = (id: string) => ACCOUNT_ID.test(id)
const DASH = '—'
const ratio = (value: number | null) => value === null ? DASH : trim(value, 2)
const coveragePercent = (value: number | null) => value === null ? uiText('未掃描') : `${trim(value * 100, 1)}%`
const thinLast = <T extends { thin: boolean }>(rows: T[]) => [...rows.filter(row => !row.thin), ...rows.filter(row => row.thin)]

/** Exact tokens against delivered work, with cache reads separate and model use side by side. */
export function EfficiencyReport({ view }: { view: ViewBridge }) {
  useUiLocale()
  const [state, setState] = useState<ViewState>({ active: false, params: {} })
  useEffect(() => view.onState(setState), [view])
  const { active, revision, params } = state
  const [days, setDays] = useState<EfficiencyDays>(14)
  const [dimension, setDimension] = useState<EfficiencyDimension>('tier')
  const read = useCallback(() => view.call('efficiency.tokens', { days }) as Promise<Report>, [view, days])
  const readAccounts = useCallback(() => view.call('providerAccount.list') as Promise<ProviderAccountList>, [view])
  const { value: current, error } = useViewResource(read, active, revision, { scope: view, key: `efficiency:${days}` })
  const { value: accounts } = useViewResource(readAccounts, active, revision)
  const names = Array.isArray(accounts?.accounts) ? accounts : null
  const account = (id: string) => accountLabel(names, id)
  const [shown, setShown] = useState<Report | null>(null)
  useEffect(() => { if (current) setShown(current) }, [current])
  const report = current ?? shown
  const shownError = useSustainedText(report ? error : null)
  return <section className="mobile-stack efficiency-report" data-mode={params.mode ?? 'desktop'} aria-label={uiText("效率")} aria-busy={!report && !error}>
    <div className="usage-ranking-controls">
      <h2 className="section-label"><Gauge size={17} aria-hidden="true"/>{uiText("交付效率")}</h2>
      <div className="usage-ranking-segment" role="group" aria-label={uiText("時間範圍")}>{WINDOWS.map(window => <Button key={window.days} type="button" aria-pressed={days === window.days} onClick={() => setDays(window.days)}>{window.label}</Button>)}</div>
    </div>
    {!report && error && <p className="mobile-error" role="alert">{uiText("讀不到效率資料：")}{error}</p>}
    {!report && !error && <LoadingSkeleton label={uiText("效率")}/>}
    {report && <>
      {shownError && <p className="mobile-error" role="alert">{uiText("最新效率資料讀取失敗，顯示的是上次結果：")}{shownError}</p>}
      {report.totals.tasksDelivered === 0
        ? <EmptyState className="empty">{uiText("這段時間沒有交付的任務")}</EmptyState>
        : <>
          <dl className="efficiency-totals" aria-label={uiText("交付摘要")}>
            <div><dt>{uiText("已交付")}</dt><dd>{report.totals.tasksDelivered} {uiText("件")}</dd></div>
            <div><dt>{uiText("折算估點")}</dt><dd>{trim(report.totals.creditedPoints, 1)} {uiText("點")}</dd></div>
            <div><dt>{uiText("每件 token")}</dt><dd>{tokens(report.totals.headlinePerTask)}</dd></div>
            <div><dt>{uiText("每百萬 token")}</dt><dd>{ratio(report.totals.pointsPerMTok)} {uiText("點")}</dd></div>
          </dl>
          <p className="page-subtitle">{uiText("用量採未快取輸入＋輸出，快取輸入")} {tokens(report.totals.tokens.cachedInput)}{uiText("（另計）· 重做")} {share(report.totals.reworkTokenShare)} {uiText("· 重試")} {share(report.totals.retryTokenShare)} {uiText("· 固定開銷")} {share(report.totals.overheadTokenShare)}{report.totals.unclassifiedTokenShare > 0 && <> {uiText("· 未分類")} {share(report.totals.unclassifiedTokenShare)}{uiText("（缺少歷史重做紀錄）")}</>}</p>
        </>}
      <DeliveryTrend trend={report.calibration?.trend}/>
      {report.calibration && <CalibrationReport data={report.calibration} coverage={report.coverage}/>}
      {report.totals.tasksDelivered > 0 && <>
          <div className="usage-ranking-controls">
            <h3 className="section-label">{uiText("分組效率")}</h3>
            <div className="usage-ranking-segment" role="group" aria-label={uiText("分組方式")}>{DIMENSIONS.map(option => <Button key={option.id} type="button" aria-pressed={dimension === option.id} onClick={() => setDimension(option.id)}>{option.label}</Button>)}</div>
          </div>
          <Table label={uiText("分組效率")} head={[uiText('項目'), uiText('件數'), uiText('點數'), uiText('每件 token'), uiText('每百萬 token 點數'), uiText('快取輸入')]} rows={thinLast(report.groups.filter(group => group.dimension === dimension)).map(group => ({
            key: group.key, thin: group.thin, label: group.dimension === 'lane' && isAccountId(group.key) ? <AccountName {...account(group.key)}/> : group.label,
            cells: [group.tasks, trim(group.points, 1), tokens(group.headlinePerTask), ratio(group.pointsPerMTok), tokens(group.tokens.cachedInput)]
          }))}/>
        </>}
      {report.models.length > 0 && <>
        <h3 className="section-label">{uiText("模型")}</h3>
        <Table label={uiText("模型用量")} head={[uiText('模型 · 推理'), uiText('請求數'), uiText('未快取輸入'), uiText('其中快取寫入'), uiText('快取輸入'), uiText('輸出'), uiText('其中推理')]} rows={report.models.map(model => ({
          key: `${model.runtime}:${model.model}:${model.effort}`, thin: false, label: [model.model, model.effort].filter(Boolean).join(' · '),
          cells: [model.tokens.requests, tokens(model.tokens.uncachedInput), tokens(model.tokens.cacheWrite), tokens(model.tokens.cachedInput), tokens(model.tokens.output), tokens(model.tokens.reasoning)]
        }))}/>
      </>}
      {report.steps.length > 0 && <>
        <h3 className="section-label">{uiText("各步驟")}</h3>
        <Table label={uiText("各步驟")} head={[uiText('流程 · 步驟'), uiText('輪數'), uiText('每輪 token'), uiText('子代理佔比'), uiText('重做比例'), uiText('重做 token 佔比'), uiText('重試 token 佔比'), uiText('退回率')]} rows={thinLast(report.steps).map(step => ({
          key: `${step.workflowId}:${step.nodeId}:${step.runtime}`, thin: step.thin, label: `${step.workflowName} · ${step.nodeName}`,
          cells: [step.visits, tokens(step.tokensPerVisit.headline), share(step.subagentShare), share(step.reworkShare), <>{share(step.reworkTokenShare)}{step.unclassifiedTokenShare > 0 && <small className="page-subtitle"> {uiText("· 未分類")} {share(step.unclassifiedTokenShare)}</small>}</>, share(step.retryTokenShare), share(step.rejectionRate)]
        }))}/>
      </>}
      {report.kinds.length > 0 && <>
        <h3 className="section-label">{uiText("用量類別")}</h3>
        <Table label={uiText("用量類別")} head={[uiText('類別'), uiText('未快取輸入＋輸出'), uiText('快取輸入'), uiText('佔比')]} rows={report.kinds.map(item => ({
          key: `${item.kind}:${item.task}`, thin: false, label: item.label, cells: [tokens(item.tokens.headline), tokens(item.tokens.cachedInput), share(item.share)]
        }))}/>
      </>}
      {report.overhead.length > 0 && <>
        <h3 className="section-label">{uiText("固定開銷")}</h3>
        <Table label={uiText("固定開銷")} head={[uiText('類別'), uiText('未快取輸入＋輸出'), uiText('快取輸入'), uiText('佔比')]} rows={report.overhead.map(item => ({
          key: `${item.kind}:${item.label}`, thin: false, label: item.label, cells: [tokens(item.tokens.headline), tokens(item.tokens.cachedInput), share(item.share)]
        }))}/>
      </>}
      <div className="page-subtitle efficiency-footer">
        <p>{[msg`用量帳本覆蓋率 ${coveragePercent(report.coverage.coverage)}（目標 98%）`, ...report.coverage.byLane.map(lane => `${isAccountId(lane.lane) ? account(lane.lane).name : uiText('其他')} ${coveragePercent(lane.coverage)}`)].join(' · ')}</p>
        {report.coverage.unattributed.length > 0 && <p>{uiText("未歸屬：")}{report.coverage.unattributed.map(row => `${REASON_LABEL[row.reason]} ${tokens(row.tokens)}`).join('、')}</p>}
        {(report.coverage.scanPending || report.coverage.scanBacklogBytes > 0) && <p>{uiText("仍在補掃 session 紀錄")}</p>}
        <p>{uiText("已交付任務有評分")} {report.coverage.deliveredTasksScored}/{report.coverage.deliveredTasks} {uiText("件")}</p>
      </div>
    </>}
  </section>
}

function Table({ label, head, rows }: { label: string; head: string[]; rows: Array<{ key: string; thin: boolean; label: ReactNode; cells: ReactNode[] }> }) {
  useUiLocale()
  return <div className="efficiency-table-scroll">
    <table className="efficiency-table" aria-label={label}>
      <thead><tr>{head.map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.key} data-thin={row.thin || undefined}>
        <td>{row.label}{row.thin && <em className="efficiency-thin">{uiText("樣本不足")}</em>}</td>
        {row.cells.map((cell, index) => <td key={index}>{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}
