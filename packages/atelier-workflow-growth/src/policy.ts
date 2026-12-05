import type { SkillEvaluation } from './contracts'
export type GrowthNode = { id: string; name: string; kind: string }
export type GrowthTask = { id: string; title: string }
export type GrowthRecord = { id: string; taskId: string; nodeId: string; status: string; createdAt: number; completedAt: number | null; visitId: string | null; attempt: number; decidedBy: string | null; model: string | null }
export type GrowthEvidence = Pick<SkillEvaluation, 'recordId' | 'nodeId' | 'taskId' | 'completedAt' | 'success' | 'durationMs'>
export type GrowthInteraction = { taskId: string | null; nodeId: string | null; answeredAt: number | null }

export interface GrowthInput {
  nodes: GrowthNode[]; workflowTasks: GrowthTask[]; records: GrowthRecord[]; interactions: GrowthInteraction[]
  observedSince: number; existing: GrowthEvidence[]; budgetMap: Map<string, number>; insert: (snapshot: SkillEvaluation) => void
}

export function skillScore(evaluations: SkillEvaluation[]): {score: number | null; samples: number} {
  const scored = evaluations.slice(-20).filter((e) => e.score !== null)
  return {
    score: scored.length ? Math.round(scored.reduce((sum, e) => sum + e.score!, 0) / scored.length) : null,
    samples: scored.length
  }
}

export function evaluationScore(input: {
  durationMs: number | null
  baselines: number[]
  interventions: number | null
  budget: number
  retries: number
  reworks: number
  success: boolean
  visitsKnown: boolean
}) {
  const sorted = input.baselines.filter((n) => n > 0).sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2)
  const baseline = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const efficiency =
    sorted.length >= 3 && input.durationMs && input.durationMs > 0
      ? Math.round(100 * Math.min(1, baseline / input.durationMs))
      : null
  const attention =
    input.interventions === null ? null : Math.round(100 * Math.min(1, input.budget / Math.max(1, input.interventions)))
  const smoothness = !input.success
    ? 0
    : input.visitsKnown
      ? Math.round(100 / (1 + input.retries + input.reworks))
      : null
  const parts = [
    [efficiency, 0.4],
    [attention, 0.3],
    [smoothness, 0.3]
  ] as const
  const weight = parts.reduce((s, [v, w]) => s + (v === null ? 0 : w), 0)
  return {
    efficiency,
    attention,
    smoothness,
    score: weight ? Math.round(parts.reduce((s, [v, w]) => s + (v ?? 0) * w, 0) / weight) : null,
    coverage: Math.round(weight * 100),
    missing: [
      efficiency === null ? '效率：需至少 3 筆較早成功樣本與有效周轉時間' : '',
      attention === null ? '注意力：歷史介入紀錄不完整' : '',
      smoothness === null ? '順暢度：缺少 visit 紀錄' : ''
    ].filter(Boolean)
  }
}

/** Same scoring rule for a detail read and the batched catalogue read. */
export function syncGrowthEvidence({ nodes, workflowTasks, records, interactions, observedSince, existing, budgetMap, insert }: GrowthInput) {
  const nodeMap = new Map(nodes.filter(node => node.kind === 'stage').map(node => [node.id, node]))
  const taskMap = new Map(workflowTasks.map(task => [task.id, task]))
  // A reassigned task retains records from its previous workflow.
  records = records.filter(record => nodeMap.has(record.nodeId))
  const known = new Set(existing.map(evaluation => evaluation.recordId))
  const groups = new Map<string, typeof records>()
  for (const r of records) {
    const key = JSON.stringify([r.taskId, r.nodeId])
    const group = groups.get(key) ?? []
    group.push(r)
    groups.set(key, group)
  }
  const byNode = new Map<string, GrowthEvidence[]>()
  for (const e of existing) {
    const list = byNode.get(e.nodeId) ?? []
    list.push(e)
    byNode.set(e.nodeId, list)
  }
  for (const r of records) {
    if (known.has(r.id) || !r.completedAt || (r.status !== 'done' && r.status !== 'failed')) continue
    const prior = groups
      .get(JSON.stringify([r.taskId, r.nodeId]))!
      .filter((p) => p.completedAt !== null && p.completedAt <= r.completedAt!)
    const visits = new Set(prior.map((p) => p.visitId).filter(Boolean))
    const retries = [...visits].reduce(
      (sum, id) => sum + Math.max(0, ...prior.filter((p) => p.visitId === id).map((p) => p.attempt - 1)),
      0
    )
    const earliest = Math.min(...prior.map((p) => p.createdAt))
    const interventions =
      earliest >= observedSince
        ? interactions.filter(
            (i) =>
              i.taskId === r.taskId &&
              i.nodeId === r.nodeId &&
              i.answeredAt !== null &&
              i.answeredAt <= r.completedAt!
          ).length + prior.filter((p) => p.decidedBy === 'human').length
        : null
    const durationMs = r.completedAt > r.createdAt ? r.completedAt - r.createdAt : null
    const budget = budgetMap.get(r.nodeId) ?? 1,
      success = r.status === 'done'
    const nodeEvidence = byNode.get(r.nodeId) ?? [],
      baselineTasks = new Map<string, number>()
    for (let i = nodeEvidence.length - 1; i >= 0 && baselineTasks.size < 20; i--) {
      const e = nodeEvidence[i]
      if (
        e.taskId !== r.taskId &&
        e.success &&
        e.durationMs !== null &&
        e.completedAt < r.completedAt &&
        !baselineTasks.has(e.taskId)
      )
        baselineTasks.set(e.taskId, e.durationMs)
    }
    const baselines = [...baselineTasks.values()]
    const score = evaluationScore({
      durationMs,
      baselines,
      interventions,
      budget,
      retries,
      reworks: Math.max(0, visits.size - 1),
      success,
      visitsKnown: prior.every((p) => !!p.visitId)
    })
    const snapshot: SkillEvaluation = {
      recordId: r.id,
      taskId: r.taskId,
      taskTitle: taskMap.get(r.taskId)!.title,
      nodeId: r.nodeId,
      nodeName: nodeMap.get(r.nodeId)!.name,
      completedAt: r.completedAt,
      success,
      durationMs,
      model: r.model,
      interventions,
      budget,
      retries,
      reworks: Math.max(0, visits.size - 1),
      ...score,
      ruleVersion: 1
    }
    insert(snapshot)
    existing.push(snapshot)
    nodeEvidence.push(snapshot)
    byNode.set(r.nodeId, nodeEvidence)
  }
}

