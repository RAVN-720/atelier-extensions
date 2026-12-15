import { EmptyState } from '../../../view-ui/Layout'
import { Pressable } from '../../../view-ui/Controls'
import { useState } from 'react'
import { WandSparkles } from 'lucide-react'
import type { WorkflowGrowthDetail } from './types'
import { useWorkflowEnvironment } from './context'
import { useAsyncAction } from './useAsyncAction'
import { TextField } from './ui'

export function scoreLabel(score: number | null) {
  return score === null ? '尚無評分' : `${score} / 100`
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
  const { api } = useWorkflowEnvironment()
  const stage = growth.stages.find((s) => s.nodeId === nodeId)
  const [budget, setBudget] = useState(String(stage?.budget ?? 1))
  const action = useAsyncAction()
  if (!stage) return null
  const records = growth.evaluations
      .filter((e) => e.nodeId === nodeId)
      .slice(-20)
      .reverse(),
    latest = records[0]
  return (
    <section className="stage-skill-panel" aria-label="步驟成效">
      <h3 className="stage-skill-heading">步驟成效 <span className="workflow-disclosure-value">{scoreLabel(stage.score)}</span></h3>
      <div className="skill-inline">
        <span>最近 {stage.samples} 筆有效樣本</span>
      </div>
      {latest ? (
        <>
          <dl className="skill-score-list">
            <div>
              <dt>效率 · 周轉時間</dt>
              <dd>{latest.efficiency ?? '未量測'}</dd>
            </div>
            <div>
              <dt>注意力 · 介入次數</dt>
              <dd>{latest.attention ?? '未量測'}</dd>
            </div>
            <div>
              <dt>順暢度</dt>
              <dd>{latest.smoothness ?? '未量測'}</dd>
            </div>
            <div>
              <dt>最近紀錄覆蓋率</dt>
              <dd>{latest.coverage}%</dd>
            </div>
          </dl>
          {latest.missing.map((reason) => (
            <p className="skill-note" key={reason}>
              {reason}
            </p>
          ))}
        </>
      ) : (
        <EmptyState className="skill-note">尚無評分。完成步驟後會留下可追溯紀錄。</EmptyState>
      )}
      <TextField
        label="每次步驟的介入預算"
        inputMode="numeric"
        value={budget}
        onChange={setBudget}
        description="注意力以人類決策與表單介入次數代理，非分鐘；只影響之後的評分。"
      />
      <Pressable
        className="wf-retry-btn"
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            if (!api.workflow.attentionBudget) throw new Error('請更新 daemon')
            await api.workflow.attentionBudget({ nodeId, budget: Number(budget) })
          }, refresh)
        }
      >
        儲存預算
      </Pressable>
      {action.error && <p role="alert">{action.error}</p>}
      <Pressable className="wf-retry-btn" disabled={!canOptimize} onClick={() => onOptimize(nodeId)}>
        <WandSparkles size={15} aria-hidden="true" /> 優化此步驟
      </Pressable>
    </section>
  )
}
