import { getDb, assertStageAttemptCapability, isReleaseRole, RELEASE_ROLE_KEYS, releaseRoleNames, releaseRoleForVisit, ValidationError, deploymentActor, hasPendingAgentInteraction } from './host'
import type { StageAttemptCapability } from '@atelier-main/stage-capability'
import {
  releaseStore,
  releaseOwned,
  assertReleasePolicy,
  releaseReceipt,
  releaseClaim,
  releaseSubject,
  acceptedReleaseRound,
} from './release-runtime'
import { registerReleaseEvidence, recheckReleaseEvidence } from './release-evidence'
import { enrollRelease, freshReleaseVersion, adoptReleaseEvidence, verifyRoundImages } from './release-provider-proof'
import { recordReleaseMergeHandoff } from './release-merge-handoff'
import { executeReleaseEffect } from './release-effects'
import { releaseReportProse } from './release-report-body'
import type { ObservationDecision, ReleaseRoundSubmission } from '@atelier-shared/release-lifecycle'

type Input = StageAttemptCapability & { expectedGeneration: number }
function actor(input: StageAttemptCapability, roles?: string[]) {
  if (!input || JSON.stringify(input).length > 262144) throw new ValidationError('發布請求資料過大或無效。')
  const owned = assertStageAttemptCapability(input)
  deploymentActor(input.taskId, input.visitId)
  if (hasPendingAgentInteraction('workflow-stage', input.taskId))
    throw new ValidationError('仍有待回答的問題，發布操作保留等待。')
  assertReleasePolicy(input.taskId)
  const role = releaseRoleForVisit(input.visitId)
  if (roles && (!role || !roles.includes(role))) throw new ValidationError('目前階段不能執行此發布操作。')
  if (isReleaseRole(role, 'finalize')) {
    const db = getDb().$client
    if (
      db
        .prepare("SELECT id FROM task_node_visits WHERE task_id=? AND status='active' AND id<>?")
        .get(input.taskId, input.visitId) ||
      db.prepare("SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'").get(input.taskId) ||
      db
        .prepare("SELECT id FROM task_stage_records WHERE task_id=? AND visit_id<>? AND status='running'")
        .get(input.taskId, input.visitId)
    )
      throw new ValidationError('其他分支尚未完成，不能對外結案。')
  }
  return { ...owned, role }
}
function scoped(input: Input, roles: string[]) {
  const owned = actor(input, roles),
    store = releaseStore()
  store.scope(input.taskId, input.expectedGeneration)
  return { ...owned, store }
}
function current(input: StageAttemptCapability, roles?: string[]) {
  return () => {
    actor(input, roles)
  }
}
function reportText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 16000 ||
    /(?:\/Users\/|\/home\/|file:\/\/|Bearer\s+|api[_-]?key\s*[:=]|gh[opsu]_[A-Za-z0-9]|Atelier|ATELIER_|localhost)/i.test(
      value,
    )
  )
    throw new ValidationError('回報內容缺漏、過長或含內部資訊，請修正後再送出。')
  return value.trim()
}
async function effect(
  input: Input,
  kind: 'image_upload' | 'merged_notice' | 'round_report' | 'final_report' | 'complete_issue',
  logicalKey: string,
  payload: Record<string, unknown>,
) {
  return executeReleaseEffect({
    taskId: input.taskId,
    generation: input.expectedGeneration,
    kind,
    logicalKey,
    payload,
    current: current(input),
  })
}
function confirmed(effect: { state: string }): void {
  if (effect.state !== 'confirmed') throw new ValidationError('Linear 操作尚未回讀確認，保留目前階段。')
}

export const releaseHandlers = {
  'releaseEvidence.register': async (input: StageAttemptCapability & { manifestPath: string }) => {
    const owned = actor(input)
    if (!owned.role && owned.node.name !== 'Frontend Preview UAT')
      throw new ValidationError('此階段不能登錄發布截圖。')
    const evidence = await registerReleaseEvidence(input)
    actor(input)
    return evidence
  },
  'releaseLifecycle.status': (input: { taskId: string }) => {
    if (!input || typeof input.taskId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(input.taskId))
      throw new ValidationError('任務識別無效。')
    return { owned: releaseOwned(input.taskId), ...releaseStore().status(input.taskId) }
  },
  'releaseLifecycle.begin': (input: StageAttemptCapability) => {
    actor(input, releaseRoleNames('merge'))
    return enrollRelease(input.taskId, input.visitId, current(input, releaseRoleNames('merge')))
  },
  'releaseLifecycle.verifyVersion': (input: Input) => {
    scoped(input, releaseRoleNames('initial', 'observation', 'finalize', 'merge'))
    return freshReleaseVersion(input.taskId, current(input))
  },
  'releaseLifecycle.mergedNotice': async (input: Input & { evidenceIds: string[] }) => {
    const { store } = scoped(input, releaseRoleNames('merge'))
    adoptReleaseEvidence(input.taskId, input.evidenceIds)
    for (const evidenceId of input.evidenceIds) {
      const upload = await effect(input, 'image_upload', evidenceId, { evidenceId })
      confirmed(upload)
    }
    const result = await effect(input, 'merged_notice', 'merged', {
      body: '已修正並合併。以下為已查驗版本的截圖；正式部署與上線驗證仍待確認。',
      evidenceIds: input.evidenceIds,
    })
    confirmed(result)
    actor(input)
    const lifecycle = store.scope(input.taskId, input.expectedGeneration)
    return {
      receiptId: recordReleaseMergeHandoff(input.visitId, lifecycle.id, lifecycle.generation),
      decision: 'verified',
    }
  },
  'releaseObservation.submitPlan': (input: Input & { expectedPlanRevision: number; decision: ObservationDecision }) => {
    const { store } = scoped(input, releaseRoleNames('initial', 'observation'))
    return store.submitPlan(input.taskId, input.expectedGeneration, input.expectedPlanRevision, input.decision)
  },
  'releaseObservation.submitRound': async (input: Input & { submission: ReleaseRoundSubmission; report: string }) => {
    const { store, role } = scoped(input, releaseRoleNames('initial', 'observation'))
    const claim = releaseClaim(input.recordId)
    if (
      claim.taskId !== input.taskId ||
      claim.visitId !== input.visitId ||
      claim.generation !== input.expectedGeneration
    )
      throw new ValidationError('查驗授權不屬於目前執行。')
    const report = reportText(input.report)
    adoptReleaseEvidence(input.taskId, input.submission?.evidenceIds)
    for (const id of input.submission.evidenceIds) recheckReleaseEvidence(id, input.taskId)
    // Re-read actual provider state after the user-facing check, not only before it.
    const version = await freshReleaseVersion(input.taskId, current(input))
    if (JSON.stringify(version.actualVersionParts) !== JSON.stringify(input.submission.actualVersionParts))
      throw new ValidationError('查驗期間上線版本已變更，需重新查驗。')
    verifyRoundImages(
      input.taskId,
      input.submission.evidenceIds,
      version.actualVersionParts,
      input.submission.result === 'pass',
    )
    const accepted = getDb()
      .$client.prepare(
        'SELECT status,result,fence FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?',
      )
      .get(claim.lifecycleId, claim.planRevision, claim.slotId) as {
      status: string
      result: string | null
      fence: number
    }
    if (['pass', 'fail', 'blocked'].includes(accepted.status)) {
      const prior = accepted.result ? JSON.parse(accepted.result) : null
      if (
        accepted.fence !== claim.fence ||
        !prior ||
        ['result', 'checks', 'evidenceIds', 'actualVersionParts', 'windowEvidence'].some(
          (key) => JSON.stringify(prior[key]) !== JSON.stringify(input.submission[key as keyof ReleaseRoundSubmission]),
        )
      )
        throw new ValidationError('本輪已有不同結果，請明確安排重新查驗。')
    } else store.completeRound(claim, { ...input.submission, versionReceiptId: version.versionReceiptId })
    for (const evidenceId of input.submission.evidenceIds)
      confirmed(await effect(input, 'image_upload', evidenceId, { evidenceId }))
    const result = await effect(input, 'round_report', store.roundReportKey(input.taskId, claim.slotId), {
      body: report,
      evidenceIds: input.submission.evidenceIds,
    })
    confirmed(result)
    actor(input)
    if (input.submission.result !== 'pass') throw new ValidationError('查驗未通過，保留本輪及失敗證據。')
    const pending = store.readyForRound(input.taskId, 'observation')
    const decision = isReleaseRole(role, 'initial') ? (pending ? 'observe' : 'ready') : 'all_pass'
    if (isReleaseRole(role, 'observation') && pending) return { pending: true, nextDueAt: pending.dueAt }
    return {
      decision,
      receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, input.expectedGeneration, role!, {
        decision,
      }),
    }
  },
  'releaseObservation.recover': async (input: Input & { report?: string }) => {
    const { store, role } = scoped(input, releaseRoleNames('initial', 'observation'))
    const round = acceptedReleaseRound(input.taskId, input.visitId)
    if (!round) throw new ValidationError('沒有本階段已保存的查驗結果。')
    const result = JSON.parse(round.result) as ReleaseRoundSubmission
    const lifecycle = store.scope(input.taskId, input.expectedGeneration)
    const logicalKey = store.roundReportKey(input.taskId, round.slot_id)
    const prior = getDb()
      .$client.prepare(
        "SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='round_report' AND logical_key=?",
      )
      .get(lifecycle.id, logicalKey) as { payload: string } | undefined
    // Recover the exact saved prose; the writer reconstructs only its confirmed image embeds.
    const saved = prior ? JSON.parse(prior.payload) : null
    const body = saved
      ? releaseReportProse(String(saved.body))
      : reportText(input.report)
    for (const evidenceId of result.evidenceIds)
      confirmed(await effect(input, 'image_upload', evidenceId, { evidenceId }))
    confirmed(await effect(input, 'round_report', logicalKey, { body, evidenceIds: result.evidenceIds }))
    if (round.status !== 'pass')
      return { pending: true, result: round.status, slotId: round.slot_id, planRevision: round.plan_revision }
    const pending = store.readyForRound(input.taskId, 'observation')
    if (isReleaseRole(role, 'observation') && pending) return { pending: true, nextDueAt: pending.dueAt }
    const decision = isReleaseRole(role, 'initial') ? (pending ? 'observe' : 'ready') : 'all_pass'
    return {
      decision,
      receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, input.expectedGeneration, role!, {
        decision,
      }),
    }
  },
  'releaseLifecycle.wait': (input: StageAttemptCapability & { dueAt: string; reason: string }) => {
    const { role } = actor(input, releaseRoleNames(...RELEASE_ROLE_KEYS))
    const due = Date.parse(input.dueAt)
    if (
      typeof input.dueAt !== 'string' ||
      input.dueAt.length > 30 ||
      !input.dueAt.endsWith('Z') ||
      !Number.isFinite(due) ||
      due <= Date.now() ||
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.length > 4000
    )
      throw new ValidationError('等待必須有有效的未來時間與原因。')
    const store = releaseStore(),
      lifecycle = store.lifecycle(input.taskId)
    getDb().$client.transaction(() => {
      if (isReleaseRole(role, 'initial', 'observation')) {
        let claim
        try {
          claim = releaseClaim(input.recordId)
        } catch {
          const saved = acceptedReleaseRound(input.taskId, input.visitId)
          if (!saved || !lifecycle) throw new ValidationError('沒有可續驗的查驗輪次。')
          if (['fail', 'blocked'].includes(saved.status))
            store.resumeRound(
              input.taskId,
              lifecycle.generation,
              saved.slot_id,
              saved.plan_revision,
              input.dueAt,
              input.reason,
            )
        }
        if (claim) {
          const row = getDb()
            .$client.prepare('SELECT status FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?')
            .get(claim.lifecycleId, claim.planRevision, claim.slotId) as { status: string } | undefined
          if (row && ['claimed', 'running'].includes(row.status)) store.deferRound(claim, input.dueAt, input.reason)
          else if (row && ['fail', 'blocked'].includes(row.status))
            store.resumeRound(
              input.taskId,
              claim.generation,
              claim.slotId,
              claim.planRevision,
              input.dueAt,
              input.reason,
            )
        }
      }
      getDb()
        .$client.prepare(
          'INSERT INTO release_visit_waits VALUES(?,?,?,?) ON CONFLICT(visit_id) DO UPDATE SET due_at=excluded.due_at,reason=excluded.reason',
        )
        .run(input.visitId, input.taskId, due, input.reason)
    })()
    return {
      releaseWait: {
        receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, lifecycle?.generation ?? 0, 'wait', {
          dueAt: input.dueAt,
          reason: input.reason,
        }),
      },
    }
  },
  'releaseLifecycle.finalize': async (input: Input & { report: string }) => {
    const { store } = scoped(input, releaseRoleNames('finalize'))
    const report = reportText(input.report),
      subject = releaseSubject(input.taskId)
    await freshReleaseVersion(input.taskId, current(input))
    const lifecycle = store.scope(input.taskId, input.expectedGeneration)
    const evidence = getDb()
      .$client.prepare('SELECT id FROM release_evidence WHERE lifecycle_id=?')
      .all(lifecycle.id) as Array<{ id: string }>
    for (const item of evidence) recheckReleaseEvidence(item.id, input.taskId)
    const blocker = store.verificationBlocker(input.taskId)
    if (blocker) throw new ValidationError(blocker)
    store.setProof(input.taskId, input.expectedGeneration, 'independent_review', {
      subjectDigest: subject.subjectDigest,
      recordId: input.recordId,
      report,
    })
    const savedFinal = getDb()
      .$client.prepare(
        "SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='final_report' AND logical_key='final'",
      )
      .get(lifecycle.id) as { payload: string } | undefined
    const saved = savedFinal ? JSON.parse(savedFinal.payload) : null
    if (!saved && report.length > 1200)
      throw new ValidationError('成果留言請精簡至 1,200 字內，先寫完成結果，再附比較或測試證據。')
    // Use screenshots from accepted current rounds, not arbitrary preview artifacts.
    const rounds = getDb().$client.prepare(
      "SELECT result FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) AND status='pass' ORDER BY due_at DESC,slot_id",
    ).all(lifecycle.id, lifecycle.plan_revision) as Array<{ result: string }>
    const evidenceIds: string[] = saved?.evidenceIds ?? [...new Set(rounds.flatMap(
      (round) => (JSON.parse(round.result) as ReleaseRoundSubmission).evidenceIds,
    ))].slice(0, 2)
    // Recover frozen prose on retry; the writer reconstructs its confirmed image embeds.
    const finalBody = saved
      ? releaseReportProse(String(saved.body))
      : `已完成，本次成果：\n\n${report}\n\n驗證：${store.passedCount(input.taskId)} 次查驗全部通過。`
    confirmed(await effect(input, 'final_report', 'final', { body: finalBody, evidenceIds }))
    confirmed(await effect(input, 'complete_issue', 'done', {}))
    actor(input)
    const finalBlocker = store.completionBlocker(input.taskId)
    if (finalBlocker) throw new ValidationError(finalBlocker)
    return {
      decision: 'verified',
      receiptId: releaseReceipt(
        input.taskId,
        input.visitId,
        input.recordId,
        input.expectedGeneration,
        releaseRoleNames('finalize')[0],
        { decision: 'verified' },
      ),
    }
  },
}
