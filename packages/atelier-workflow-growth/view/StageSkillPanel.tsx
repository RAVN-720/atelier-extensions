import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { EmptyState } from '../../../view-ui/Layout'
import { Pressable } from '../../../view-ui/Controls'
import { PropertyBar, PropertyNumber } from '../../../view-ui/Properties'
import { Gauge, WandSparkles } from 'lucide-react'
import type { WorkflowGrowthDetail } from '@atelier-shared/workflow-growth'
import { useWorkflowEnvironment } from './context'
import { useAsyncAction } from './useAsyncAction'

export function scoreLabel(score: number | null) {
  return score === null ? uiText('尚無評分') : `${score} / 100`
}

export function StageSkillPanel({
  nodeId,
  growth,
  onOptimize,
  refresh,canOptimize=true
}: {
  nodeId: string
  growth: WorkflowGrowthDetail
  onOptimize: (nodeId: string) => void
  canOptimize?:boolean
  refresh: () => void
}) {
  useUiLocale()
  const { api } = useWorkflowEnvironment()
  const stage = growth.stages.find((s) => s.nodeId === nodeId)
  const action = useAsyncAction()
  if (!stage) return null
  const records = growth.evaluations
      .filter((e) => e.nodeId === nodeId)
      .slice(-20)
      .reverse(),
    latest = records[0]
  return (
    <section className="stage-skill-panel" aria-label={uiText("步驟成效")}>
      <h3 className="stage-skill-heading">{uiText("步驟成效")} <span className="workflow-disclosure-value">{scoreLabel(stage.score)}</span></h3>
      <div className="skill-inline">
        <span>{uiText("最近")} {stage.samples} {uiText("筆有效樣本")}</span>
      </div>
      {latest ? (
        <>
          <dl className="skill-score-list">
            <div>
              <dt>{uiText("效率 · 周轉時間")}</dt>
              <dd>{latest.efficiency ?? uiText('未量測')}</dd>
            </div>
            <div>
              <dt>{uiText("注意力 · 介入次數")}</dt>
              <dd>{latest.attention ?? uiText('未量測')}</dd>
            </div>
            <div>
              <dt>{uiText("順暢度")}</dt>
              <dd>{latest.smoothness ?? uiText('未量測')}</dd>
            </div>
            <div>
              <dt>{uiText("最近紀錄覆蓋率")}</dt>
              <dd>{latest.coverage}%</dd>
            </div>
          </dl>
          {latest.missing.map((reason) => (
            <p className="skill-note" key={reason} data-append-key={reason}>
              {reason}
            </p>
          ))}
        </>
      ) : (
        <EmptyState className="skill-note">{uiText("尚無評分。完成步驟後會留下可追溯紀錄。")}</EmptyState>
      )}
      <PropertyBar name={uiText("評分設定")}>
        <PropertyNumber name={uiText("每次步驟的介入預算")} Icon={Gauge} value={stage.budget} max={100} integer
          display={msg`介入預算 ${stage.budget} 次`} disabled={action.busy}
          onCommit={budget => void action.run(async () => {
            if (!api.workflow.attentionBudget) throw new Error(uiText('請更新 daemon'))
            await api.workflow.attentionBudget({ nodeId, budget })
          }, refresh)}/>
      </PropertyBar>
      <p className="skill-note">{uiText("依人工決策和填寫表單的次數計算，只影響之後的評分。")}</p>
      {action.error && <p role="alert">{action.error}</p>}
      <Pressable className="wf-retry-btn" disabled={!canOptimize} onClick={() => onOptimize(nodeId)}>
        <WandSparkles size={15} aria-hidden="true" /> {uiText("優化此步驟")}
      </Pressable>
    </section>
  )
}
