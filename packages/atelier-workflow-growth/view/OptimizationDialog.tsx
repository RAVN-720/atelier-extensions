import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { Dialog } from '../../../view-ui/Overlay'
import { useEffect,useRef,useState } from 'react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { ClaySprite } from './ClaySprite'
import './sprite.css'
import { X } from 'lucide-react'
import { SelectField,TextArea } from './ui'
import { useWorkflowEnvironment } from './context'
import type { OptimizationIntent,OptimizationReceipt,WorkflowGrowthDetail } from '@atelier-shared/workflow-growth'
import type { Target, WorkflowSkillSummaries } from './context'
const unavailable=()=>new Error(uiText('此 daemon 尚未支援流程養成，請更新後重試。'))
export function OptimizationDialog({
  active,
  target,
  library,
  detail,
  pending,
  onCaptured,
  onClose,
  onAccepted
}: {
  active: boolean
  target: Target
  library: WorkflowSkillSummaries | null
  detail: WorkflowGrowthDetail | null
  pending: OptimizationIntent | null
  onCaptured: (i: OptimizationIntent) => void
  onClose: () => void
  onAccepted: () => void
}) {
  useUiLocale()
  const { api, openTask, pendingPrefix, view,session } = useWorkflowEnvironment()
  const [seed]=useState(()=>{try {const data=JSON.parse(session??'{}');return {goal:typeof data.goal==='string'?data.goal:'',taskId:typeof data.taskId==='string'?data.taskId:''}}catch{return {goal:'',taskId:''}}})
  const [goal, setGoal] = useState(pending?.goal ?? seed.goal),
    [taskId, setTaskId] = useState(pending?.taskId ?? seed.taskId)
  const saveSession=(nextGoal:string,nextTask:string)=>view.emit('session',JSON.stringify({goal:nextGoal,taskId:nextTask}))
  const [intent, setIntent] = useState(pending),
    [receipt, setReceipt] = useState<OptimizationReceipt | null>(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [checkedAbsent, setCheckedAbsent] = useState(false)
  const mounted = useRef(false),
    admitted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const submit = async (check = false) => {
    if (admitted.current) return
    admitted.current = true
    setBusy(true)
    setError(null)
    try {
      if (!api.workflow.optimize || !api.workflow.optimizationReceipt || !library) throw unavailable()
      const command = intent ?? {
        workflowId: target.workflowId,
        nodeId: target.nodeId,
        taskId: taskId || undefined,
        goal: goal.trim(),
        requestId: crypto.randomUUID(),
        authority: library.authority
      }
      if (!intent) {
        await view.setDrafts({ [pendingPrefix + command.requestId]: JSON.stringify(command) })
        setIntent(command)
        onCaptured(command)
      }
      const result = check ? await api.workflow.optimizationReceipt(command) : await api.workflow.optimize(command)
      if (!mounted.current) return
      if (!result) {
        setCheckedAbsent(true)
        setError(uiText('尚無接受紀錄。可用原請求重試，不會重複建立任務。'))
        return
      }
      if (result.requestId !== command.requestId) throw new Error(uiText('回覆與原請求不符，請保留原請求並重試確認'))
      await view.setDrafts({ [pendingPrefix + command.requestId]: null })
      setReceipt(result)
      onAccepted()
    } catch (e) {
      if (mounted.current) setError(String(e instanceof Error ? e.message : e))
    } finally {
      admitted.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const cancel = async () => {
    if (!intent || admitted.current || !api.workflow.cancelOptimization) return
    admitted.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.workflow.cancelOptimization(intent)
      if (!mounted.current) return
      if (!result.cancelled && !result.receipt) throw new Error(uiText('尚未確認取消，請保留原請求'))
      if (result.receipt && result.receipt.requestId !== intent.requestId) throw new Error(uiText('回覆與原請求不符'))
      await view.setDrafts({ [pendingPrefix + intent.requestId]: null })
      if (result.receipt) setReceipt(result.receipt)
      else {
        setIntent(null)
        setCheckedAbsent(false)
      }
      onAccepted()
    } catch (e) {
      if (mounted.current) setError(String(e instanceof Error ? e.message : e))
    } finally {
      admitted.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const source = library?.skills.find((s) => s.workflow.id === target.workflowId)
  if (!active) return null
  return (
    <Dialog className="optimization-dialog" aria-label={uiText("優化流程")} onEscape={onClose}>
      <div className="skill-inline">
        <h2>{uiText("優化流程")}</h2>
        <Pressable className="icon-btn" aria-label={uiText("關閉")} onClick={onClose}>
          <X size={18} />
        </Pressable>
      </div>
      {receipt ? (
        <div role="status">
          <ClaySprite mood="happy"/>
          <h3>{uiText("已建立優化任務")}</h3>
          <p>{uiText("任務已加入待辦，由排程器接手。")}</p>
          <Pressable
            className="wf-add-btn"
            onClick={() => {
              openTask(receipt.taskId)
              onClose()
            }}
          >
            {uiText("查看任務")}
          </Pressable>
        </div>
      ) : (
        <>
          <p>
            {source?.workflow.name ?? target.workflowId}
            {target.nodeId ? ` › ${target.nodeName ?? target.nodeId}` : ''}
          </p>
          <SelectField
            label={uiText("指定任務（可選）")}
            value={taskId}
            onChange={value=>{setTaskId(value);saveSession(goal,value)}}
            isDisabled={!!intent}
            options={[
              { value: '', label: uiText('整個流程／步驟') },
              ...(detail?.workflowId === target.workflowId
                ? detail.tasks.map((t) => ({ value: t.id, label: t.title }))
                : [])
            ]}
          />
          <TextArea
            label={uiText("改善目標")}
            value={goal}
            onChange={value=>{setGoal(value);saveSession(value,taskId)}}
            isDisabled={!!intent}
            placeholder={uiText("例如：減少開發階段的反覆確認")}
          />
          <p className="skill-note">
            {uiText("建立待辦優化任務，產出分析、改善與驗證方案。原流程變更另待批准。")}
          </p>
          {busy && <LoadingSkeleton label={uiText("優化請求結果")} compact/>}
          {error && <p role="alert">{error}</p>}
          {intent ? (
            <>
              <Pressable
                className="wf-retry-btn"
                disabled={busy || !api.workflow.cancelOptimization}
                onClick={() => void cancel()}
              >
                {uiText("取消未接受的請求")}
              </Pressable>
              <p className="skill-note">{uiText("原請求已保存；關閉後仍可確認，不會重複建立任務。")}</p>
              <Pressable className="wf-retry-btn" disabled={busy} onClick={() => void submit(true)}>
                {uiText("確認原請求結果")}
              </Pressable>
              {checkedAbsent && (
                <Pressable className="wf-add-btn" disabled={busy} onClick={() => void submit()}>
                  {uiText("以原請求重試")}
                </Pressable>
              )}
            </>
          ) : (
            <>
              <Pressable
                className="wf-add-btn"
                disabled={busy || !goal.trim() || goal.length > 2000 || !library}
                onClick={() => void submit()}
              >
                {uiText("建立優化任務")}
              </Pressable>
            </>
          )}
        </>
      )}
    </Dialog>
  )
}
