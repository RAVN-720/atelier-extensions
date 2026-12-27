import { useState } from 'react'
import { Button, Pressable } from '../../../../view-ui/Controls'
import { messages, useLocale } from '../../../../view-ui/i18n'
import type { Calibration } from '../../src/efficiency/report'
import type { EfficiencyCoverage } from '@atelier-shared/contracts/efficiency'
import { share, tokens, trim } from './format'

type Task = Calibration['rows'][number]
const { t, msg } = messages({
  '用量預估': 'Token estimates',
  '已交付任務中，{0}／{1} 件可比較': '{0} of {1} delivered tasks compared',
  '用量紀錄尚未完整，結果可能變動。': 'Usage records are incomplete. Results may change.',
  '預估 token': 'Estimated tokens',
  '實際 token': 'Actual tokens',
  '校準後誤差': 'Calibrated error',
  '等比例估點誤差': 'Proportional error',
  '依專案、流程和四項評分，參考任務建立前 30 天的交付紀錄。每件誤差取絕對值後加總，除以實際總用量，越低越準。': 'Estimates compare project, workflow and four scores using deliveries in the 30 days before task creation. Error is total absolute deviation divided by actual usage. Lower is better.',
  '至少要有 5 件可比較的交付任務，才會顯示誤差。': 'At least 5 comparable deliveries are needed to report error.',
  '超出預估的任務': 'Tasks above estimate',
  '交付狀態': 'Delivery status',
  '已交付': 'Delivered',
  '進行中': 'In progress',
  '有 {0} 件進行中任務可比較，累計用量不計入交付誤差。': 'Usage to date for {0} comparable open tasks is excluded from delivery error.',
  '可比較的任務都在預估內。': 'All comparable tasks are within estimate.',
  '沒有足夠資料可比較。': 'Insufficient data for comparison.',
  '顯示前 {0} 件': 'Show top {0}',
  '收合清單': 'Show fewer',
  '實際': 'Actual',
  '預估': 'Estimated',
  '重做': 'Rework',
  '重試': 'Retry',
  '未分類': 'Unclassified',
  '最高用量': 'Top step',
  '原估 {0} 點 → 校準 {1} 點 · 參考 {2} 件相似任務': '{0} pts → {1} calibrated pts · {2} similar tasks',
  '按超出用量排序，最多列出前 {0} 件。': 'Showing up to {0} tasks with the most tokens above estimate.',
  '選取任務名稱': 'Select task title',
  '選取任務 ID': 'Select task ID',
  '超出預估': 'Above estimate'
})
const percent = (fraction: number | null) => fraction === null ? '—' : `${trim(fraction * 100, 1)}%`
const initialCount = 5

export function CalibrationReport({ data, coverage }: { data: Calibration; coverage: EfficiencyCoverage }) {
  useLocale()
  const [tab, select] = useState<'rows' | 'active'>(data.active.length ? 'active' : 'rows')
  const [expanded, setExpanded] = useState(false)
  const count = tab === 'active' ? data.activeOverruns : data.overruns
  const evaluated = tab === 'active' ? data.activeEvaluated : data.evaluated
  const rows = data[tab]
  const pending = coverage.scanPending || coverage.scanBacklogBytes > 0 || !coverage.met
  return <section className="calibration" data-part="calibration" aria-label={t('用量預估')}>
    <div className="usage-ranking-controls">
      <h3 className="section-label">{t('用量預估')}</h3>
      <span className="page-subtitle">{msg`已交付任務中，${data.evaluated}／${data.eligible} 件可比較`}</span>
    </div>
    {pending && <p className="calibration-warning">{t('用量紀錄尚未完整，結果可能變動。')}</p>}
    {data.evaluated > 0 && <dl className="efficiency-totals">
      <div><dt>{t('預估 token')}</dt><dd>{tokens(data.expected)}</dd></div>
      <div><dt>{t('實際 token')}</dt><dd>{tokens(data.actual)}</dd></div>
      <div><dt>{t('校準後誤差')}</dt><dd>{percent(data.wape)}</dd></div>
      <div><dt>{t('等比例估點誤差')}</dt><dd>{percent(data.baselineWape)}</dd></div>
    </dl>}
    <p className="page-subtitle">{data.wape === null
      ? t('至少要有 5 件可比較的交付任務，才會顯示誤差。')
      : t('依專案、流程和四項評分，參考任務建立前 30 天的交付紀錄。每件誤差取絕對值後加總，除以實際總用量，越低越準。')}</p>
    <div className="usage-ranking-controls calibration-tasks">
      <h3 className="section-label">{t('超出預估的任務')}</h3>
      <div className="usage-ranking-segment" role="group" aria-label={t('交付狀態')}>
        {(['active', 'rows'] as const).map(key => <Button key={key} aria-pressed={key === tab}
          onClick={() => { select(key); setExpanded(false) }}>
          {key === 'rows' ? t('已交付') : t('進行中')} {key === 'rows' ? data.overruns : data.activeOverruns}
        </Button>)}
      </div>
    </div>
    {tab === 'active' && <p className="page-subtitle">{msg`有 ${data.activeEvaluated} 件進行中任務可比較，累計用量不計入交付誤差。`}</p>}
    {count > rows.length && <p className="page-subtitle">{msg`按超出用量排序，最多列出前 ${rows.length} 件。`}</p>}
    {rows.length ? <ol aria-label={t('超出預估的任務')}>
      {rows.slice(0, expanded ? rows.length : initialCount).map(task => <Overrun key={task.taskId} task={task}/>)}
    </ol> : <p className="page-subtitle">{!evaluated ? t('沒有足夠資料可比較。') : t('可比較的任務都在預估內。')}</p>}
    {rows.length > initialCount && <Button className="calibration-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? t('收合清單') : msg`顯示前 ${rows.length} 件`}
    </Button>}
  </section>
}

function Overrun({ task }: { task: Task }) {
  const portion = (amount: number) => share(task.actual ? amount / task.actual : null)
  const title = task.title || task.taskId
  // The efficiency frame has neither host navigation nor clipboard permissions.
  const label = t(task.title ? '選取任務名稱' : '選取任務 ID')
  return <li className="calibration-row" data-part="calibration-row">
    <div className="calibration-task">
      <Pressable aria-label={`${label} · ${title}`} title={`${label} · ${task.taskId}`}
        onClick={event => window.getSelection()?.selectAllChildren(event.currentTarget)}>
        {title}
      </Pressable>
      <span className="page-subtitle">{msg`原估 ${task.points} 點 → 校準 ${task.calibratedPoints.toFixed(1)} 點 · 參考 ${task.samples} 件相似任務`}</span>
    </div>
    <div className="calibration-step">
      <span>{t('最高用量')} · {task.step ? `${task.step} ${tokens(task.stepTokens)}` : '—'}</span>
      <span className="page-subtitle">{t('重做')} {portion(task.rework)} · {t('重試')} {portion(task.retry)}
        {task.unclassified > 0 && <> · {t('未分類')} {portion(task.unclassified)}</>}</span>
    </div>
    <div className="calibration-cost">
      <strong title={t('超出預估')}>+{tokens(task.excess)} token</strong>
      <span className="page-subtitle">{t('預估')} {tokens(task.expected)} · {t('實際')} {tokens(task.actual)}</span>
    </div>
  </li>
}
