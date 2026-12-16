import { Gauge } from 'lucide-react'
import { Button } from '../../../../view-ui/Controls'
import { EmptyState } from '../../../../view-ui/Layout'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { LoadingSkeleton } from '../LoadingSkeleton'
import { AccountName, accountLabel } from '../accounts'
import type { ViewBridge, ViewState } from '../bridge'
import type { ProviderAccountList } from '../contracts'
import { useSustainedText, useViewResource } from '../useViewResource'
import type { EfficiencyDays, EfficiencyDimension, EfficiencyReport as Report } from './contracts'
import '../dashboard.css'
import './efficiency-report.css'

const WINDOWS: Array<{ days: EfficiencyDays; label: string }> = [{ days: 7, label: '7 天' }, { days: 14, label: '14 天' }, { days: 30, label: '30 天' }]
const DIMENSIONS: Array<{ id: EfficiencyDimension; label: string }> = [{ id: 'tier', label: '大小' }, { id: 'lane', label: '帳號' }, { id: 'model', label: '模型' }, { id: 'project', label: '專案' }]
const REASON_LABEL: Record<string, string> = { ledger_pending: '等待完成歸屬比對', temp_dir: '暫存資料夾', missing_attribution: '缺少歷史歸屬', no_atelier_run: '找不到對應執行', before_first_run: '早於首次執行' }
const ACCOUNT_ID = /^(?:codex1|codex2|claude|(?:codex|claude)-[0-9a-f]{8})$/
const isAccountId = (id: string) => ACCOUNT_ID.test(id)
const DASH = '—'
const trim = (value: number, digits: number) => String(Number(value.toFixed(digits)))
export const tokens = (value: number | null): string => value === null ? DASH : value < 10_000 ? Math.round(value).toLocaleString('en-US') : value < 100_000_000 ? `${trim(value / 10_000, 1)} 萬` : `${trim(value / 100_000_000, 2)} 億`
const ratio = (value: number | null) => value === null ? DASH : trim(value, 2)
/** Fraction 0–1 as a whole percent; a non-zero value below 1% stays visible. */
export const share = (value: number | null) => value === null ? DASH : value > 0 && value < 0.01 ? '<1%' : `${Math.round(value * 100)}%`
const coveragePercent = (value: number | null) => value === null ? '未掃描' : `${trim(value * 100, 1)}%`
const thinLast = <T extends { thin: boolean }>(rows: T[]) => [...rows.filter(row => !row.thin), ...rows.filter(row => row.thin)]

/** Exact tokens against delivered work, with cache reads separate and model use side by side. */
export function EfficiencyReport({ view }: { view: ViewBridge }) {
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
  return <section className="mobile-stack efficiency-report" data-mode={params.mode ?? 'desktop'} aria-label="效率" aria-busy={!report && !error}>
    <div className="usage-ranking-controls">
      <h2 className="section-label"><Gauge size={17} aria-hidden="true"/>交付效率</h2>
      <div className="usage-ranking-segment" role="group" aria-label="時間範圍">{WINDOWS.map(window => <Button key={window.days} type="button" aria-pressed={days === window.days} onClick={() => setDays(window.days)}>{window.label}</Button>)}</div>
    </div>
    {!report && error && <p className="mobile-error" role="alert">讀不到效率資料：{error}</p>}
    {!report && !error && <LoadingSkeleton label="效率"/>}
    {report && <>
      {shownError && <p className="mobile-error" role="alert">最新效率資料讀取失敗，顯示的是上次結果：{shownError}</p>}
      {report.totals.tasksDelivered === 0
        ? <EmptyState className="empty">這段時間沒有交付的任務</EmptyState>
        : <>
          <dl className="efficiency-totals" aria-label="交付摘要">
            <div><dt>已交付</dt><dd>{report.totals.tasksDelivered} 件</dd></div>
            <div><dt>完成點數</dt><dd>{trim(report.totals.creditedPoints, 1)} 點</dd></div>
            <div><dt>每件 token</dt><dd>{tokens(report.totals.headlinePerTask)}</dd></div>
            <div><dt>每百萬 token</dt><dd>{ratio(report.totals.pointsPerMTok)} 點</dd></div>
          </dl>
          <p className="page-subtitle">用量採未快取輸入＋輸出，快取輸入 {tokens(report.totals.tokens.cachedInput)}（另計）· 重做 {share(report.totals.reworkTokenShare)} · 重試 {share(report.totals.retryTokenShare)} · 固定開銷 {share(report.totals.overheadTokenShare)}{report.totals.unclassifiedTokenShare > 0 && <> · 未分類 {share(report.totals.unclassifiedTokenShare)}（缺少歷史重做紀錄）</>}</p>
          <div className="usage-ranking-controls">
            <h3 className="section-label">分組效率</h3>
            <div className="usage-ranking-segment" role="group" aria-label="分組方式">{DIMENSIONS.map(option => <Button key={option.id} type="button" aria-pressed={dimension === option.id} onClick={() => setDimension(option.id)}>{option.label}</Button>)}</div>
          </div>
          <Table label="分組效率" head={['項目', '件數', '點數', '每件 token', '每百萬 token 點數', '快取輸入']} rows={thinLast(report.groups.filter(group => group.dimension === dimension)).map(group => ({
            key: group.key, thin: group.thin, label: group.dimension === 'lane' && isAccountId(group.key) ? <AccountName {...account(group.key)}/> : group.label,
            cells: [group.tasks, trim(group.points, 1), tokens(group.headlinePerTask), ratio(group.pointsPerMTok), tokens(group.tokens.cachedInput)]
          }))}/>
        </>}
      {report.models.length > 0 && <>
        <h3 className="section-label">模型</h3>
        <Table label="模型用量" head={['模型 · 推理', '請求數', '未快取輸入', '其中快取寫入', '快取輸入', '輸出', '其中推理']} rows={report.models.map(model => ({
          key: `${model.runtime}:${model.model}:${model.effort}`, thin: false, label: [model.model, model.effort].filter(Boolean).join(' · '),
          cells: [model.tokens.requests, tokens(model.tokens.uncachedInput), tokens(model.tokens.cacheWrite), tokens(model.tokens.cachedInput), tokens(model.tokens.output), tokens(model.tokens.reasoning)]
        }))}/>
      </>}
      {report.steps.length > 0 && <>
        <h3 className="section-label">各步驟</h3>
        <Table label="各步驟" head={['流程 · 步驟', '輪數', '每輪 token', '子代理佔比', '重做比例', '重做 token 佔比', '重試 token 佔比', '退回率']} rows={thinLast(report.steps).map(step => ({
          key: `${step.workflowId}:${step.nodeId}:${step.runtime}`, thin: step.thin, label: `${step.workflowName} · ${step.nodeName}`,
          cells: [step.visits, tokens(step.tokensPerVisit.headline), share(step.subagentShare), share(step.reworkShare), <>{share(step.reworkTokenShare)}{step.unclassifiedTokenShare > 0 && <small className="page-subtitle"> · 未分類 {share(step.unclassifiedTokenShare)}</small>}</>, share(step.retryTokenShare), share(step.rejectionRate)]
        }))}/>
      </>}
      {report.kinds.length > 0 && <>
        <h3 className="section-label">用量類別</h3>
        <Table label="用量類別" head={['類別', '未快取輸入＋輸出', '快取輸入', '佔比']} rows={report.kinds.map(item => ({
          key: `${item.kind}:${item.task}`, thin: false, label: item.label, cells: [tokens(item.tokens.headline), tokens(item.tokens.cachedInput), share(item.share)]
        }))}/>
      </>}
      {report.overhead.length > 0 && <>
        <h3 className="section-label">固定開銷</h3>
        <Table label="固定開銷" head={['類別', '未快取輸入＋輸出', '快取輸入', '佔比']} rows={report.overhead.map(item => ({
          key: `${item.kind}:${item.label}`, thin: false, label: item.label, cells: [tokens(item.tokens.headline), tokens(item.tokens.cachedInput), share(item.share)]
        }))}/>
      </>}
      <div className="page-subtitle efficiency-footer">
        <p>{[`用量帳本覆蓋率 ${coveragePercent(report.coverage.coverage)}（目標 98%）`, ...report.coverage.byLane.map(lane => `${isAccountId(lane.lane) ? account(lane.lane).name : '其他'} ${coveragePercent(lane.coverage)}`)].join(' · ')}</p>
        {report.coverage.unattributed.length > 0 && <p>未歸屬：{report.coverage.unattributed.map(row => `${REASON_LABEL[row.reason]} ${tokens(row.tokens)}`).join('、')}</p>}
        {(report.coverage.scanPending || report.coverage.scanBacklogBytes > 0) && <p>仍在補掃 session 紀錄</p>}
        <p>已交付任務有評分 {report.coverage.deliveredTasksScored}/{report.coverage.deliveredTasks} 件</p>
      </div>
    </>}
  </section>
}

function Table({ label, head, rows }: { label: string; head: string[]; rows: Array<{ key: string; thin: boolean; label: ReactNode; cells: ReactNode[] }> }) {
  return <div className="efficiency-table-scroll">
    <table className="efficiency-table" aria-label={label}>
      <thead><tr>{head.map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.key} data-thin={row.thin || undefined}>
        <td>{row.label}{row.thin && <em className="efficiency-thin">樣本不足</em>}</td>
        {row.cells.map((cell, index) => <td key={index}>{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}
