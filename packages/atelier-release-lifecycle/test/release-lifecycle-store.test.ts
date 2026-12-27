// @vitest-environment node
import './extension'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { migrateReleaseLifecycle } from '@atelier-main/db/release-lifecycle'
import { ReleaseLifecycleStore, validateObservationDecision } from '../src/release-lifecycle-store'
import type {
  LifecycleEvidenceReceipt,
  ObservationDecision,
  ReleaseRoundClaim,
  ReleaseRoundSubmission,
  ReleaseSubject,
} from '@atelier-shared/release-lifecycle'
let db: Database.Database,
  store: ReleaseLifecycleStore,
  now = Date.UTC(2026, 10, 4)
const subject: ReleaseSubject = {
  taskId: 'task',
  workflowId: 'workflow',
  reviewVisitId: 'review',
  humanVisitId: 'human',
  subjectDigest: 'd'.repeat(64),
  sourceIssue: { none: 'No original Linear issue.' },
  versionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'a'.repeat(40) }],
}
const decision = (count = 0): ObservationDecision => ({
  required: count > 0,
  rationale: 'Wait for each natural data window.',
  originalProblem: 'Missing pipeline data',
  criteria: ['Rows present'],
  slots: Array.from({ length: count }, (_, i) => ({
    slotId: `slot${i}`,
    dueAt: new Date(now + i * 60000).toISOString(),
    window: `window ${i}`,
    latePolicy: 'Require historical rows for this window.',
    method: 'Read only query',
    passCriteria: ['Rows present'],
  })),
})
const evidence = (): LifecycleEvidenceReceipt => ({
  id: 'image',
  taskId: 'task',
  generation: 1,
  visitId: 'preview',
  subjectDigest: subject.subjectDigest,
  path: '/retained/screenshot.png',
  sha256: 'c'.repeat(64),
  mime: 'image/png',
  bytes: 40,
  width: 1,
  height: 1,
  capturedAt: new Date(now).toISOString(),
  environment: 'production',
  scenario: 'Rows present',
  sourceUrl: 'https://example.com',
  redaction: 'No secrets',
  relevance: 'Shows pipeline rows',
  versionParts: subject.versionParts,
})
function setup(count = 0) {
  store.setMode(1, 'active', 'test-activation')
  store.enroll(subject)
  store.registerEvidence(evidence())
  for (const kind of ['merge', 'deployment'] as const)
    store.setProof('task', 1, kind, { subjectDigest: subject.subjectDigest })
  store.submitPlan('task', 1, 0, decision(count))
  confirmed('merged_notice', 'merged')
}
function confirmed(kind: 'merged_notice' | 'round_report' | 'final_report' | 'complete_issue', logicalKey: string) {
  const e = store.ensureEffect('task', 1, kind, logicalKey, { body: 'Report' })
  const claim = store.claimEffect('task', 1, e.id)!
  store.settleEffect('task', 1, e.id, claim.effect.fence, claim.modeGeneration, {
    state: 'confirmed',
    remoteId: 'not_applicable',
    readback: { payloadHash: e.payload_hash, subjectDigest: subject.subjectDigest },
  })
}
function submission(): ReleaseRoundSubmission {
  return {
    result: 'pass',
    checks: [{ name: 'Rows present', result: 'pass', evidenceIds: ['image'] }],
    evidenceIds: ['image'],
    actualVersionParts: subject.versionParts,
    versionReceiptId: store.setProof('task', 1, 'version', {
      subjectDigest: subject.subjectDigest,
      versionParts: subject.versionParts,
    }),
    windowEvidence: 'Historical rows cover the required window.',
  }
}
function finish(role: 'initial' | 'observation', visitId: string) {
  const c = store.claimDue('task', 1, visitId, () => false, role)!
  expect(c).not.toBeNull()
  store.completeRound(c, {
    ...submission(),
    windowEvidence: `Historical rows independently cover ${c.slotId}'s assigned data window.`,
  })
  confirmed('round_report', store.roundReportKey('task', c.slotId))
  return c
}
beforeEach(() => {
  now = Date.UTC(2026, 10, 4)
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(
    "CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,workflow_id TEXT); INSERT INTO tasks VALUES('task','in_progress','workflow')",
  )
  migrateReleaseLifecycle(db)
  store = new ReleaseLifecycleStore(db, () => now)
})
afterEach(() => db.close())
describe('durable observation', () => {
  it('defaults to shadow, migrates twice and cannot launch or create effects before activation', () => {
    migrateReleaseLifecycle(db)
    store.enroll(subject)
    expect(store.control().mode).toBe('shadow')
    expect(() => store.claimDue('task', 1, 'v', () => false, 'initial')).toThrow()
    expect(() => store.ensureEffect('task', 1, 'merged_notice', 'm', {})).toThrow()
  })
  it('completes four rounds using one observation visit without hitting a graph loop or counting retries', () => {
    setup(4)
    finish('initial', 'initial-visit')
    for (let i = 0; i < 4; i++) {
      now += 60000
      finish('observation', 'same-observation-visit')
    }
    expect(store.passedCount('task')).toBe(5)
    expect(store.verificationBlocker('task')).toBeNull()
    expect(store.completionBlocker('task')).not.toBeNull()
    store.setProof('task', 1, 'independent_review', { subjectDigest: subject.subjectDigest })
    confirmed('final_report', 'final')
    confirmed('complete_issue', 'done')
    expect(store.completionBlocker('task')).toBeNull()
  })
  it('persists blocked initial data window and resumes exactly that slot after restart', () => {
    setup()
    const c = store.claimDue('task', 1, 'initial-visit', () => false, 'initial')!
    store.deferRound(c, new Date(now + 60000).toISOString(), 'Natural run has not occurred.')
    store = new ReleaseLifecycleStore(db, () => now)
    expect(store.claimDue('task', 1, 'initial-visit', () => false, 'initial')).toBeNull()
    expect(store.passedCount('task')).toBe(0)
    now += 60000
    finish('initial', 'initial-visit')
    expect(store.passedCount('task')).toBe(1)
    expect(() => store.completeRound(c, submission())).toThrow()
  })
  it('does not reclaim a live runner even after lease expiration and fences stale callbacks', () => {
    setup()
    const c = store.claimDue('task', 1, 'v1', () => false, 'initial')!
    now += 900001
    expect(store.claimDue('task', 1, 'v2', () => true, 'initial')).toBeNull()
    const replacement = store.claimDue('task', 1, 'v2', () => false, 'initial')!
    expect(replacement.fence).toBeGreaterThan(c.fence)
    expect(() => store.completeRound(c, submission())).toThrow()
    store.completeRound(replacement, submission())
    expect(() => store.completeRound(replacement, submission())).toThrow()
    expect(store.passedCount('task')).toBe(1)
  })
  it('retains failed criteria and cannot remove required slots in a plan replacement', () => {
    setup(1)
    const revised = decision(0)
    revised.supersessionReason = 'Skip'
    expect(() => store.submitPlan('task', 1, 1, revised)).toThrow()
    expect(store.status('task')?.planRevision).toBe(1)
  })
  it('does not count fail, missing evidence, missing checks, changed version or cross-task evidence as pass', () => {
    setup()
    const c = store.claimDue('task', 1, 'initial', () => false, 'initial')!
    for (const bad of [
      { evidenceIds: ['other'] },
      { checks: [] },
      { actualVersionParts: [{ canonicalRepo: 'github.com/team/repo', commit: 'b'.repeat(40) }] },
      { checks: [{ name: 'Rows present', result: 'blocked', evidenceIds: ['image'] }] },
    ])
      expect(() => store.completeRound(c, { ...submission(), ...bad } as ReleaseRoundSubmission)).toThrow()
    store.completeRound(c, {
      ...submission(),
      result: 'fail',
      checks: [{ name: 'Rows present', result: 'fail', evidenceIds: ['image'] }],
    })
    expect(store.passedCount('task')).toBe(0)
    expect(store.verificationBlocker('task')).not.toBeNull()
  })
  it('shares evidence across checks but rejects duplicates within one check before reporting mixed outcomes', () => {
    setup()
    const claim = store.claimDue('task', 1, 'initial', () => false, 'initial')!
    const sample = submission(), check = sample.checks[0]
    const submit = (checks: ReleaseRoundSubmission['checks']) => store.completeRound(claim, { ...sample, checks })
    const blocked = { ...check, result: 'blocked' as const }
    expect(() => submit([blocked, { ...check, evidenceIds: ['image', 'image'] }])).toThrow('查驗項目證據不完整。')
    expect(() => submit([blocked, check])).toThrow('未通過的項目不得計為通過。')
    expect(() => submit(Array(101).fill(check))).toThrow('查驗結果缺少檢查、版本或證據。')
    submit(Array(100).fill(check))
    expect(store.passedCount('task')).toBe(1)
  })
  it('holds a future slot, old generation, canceled task and off-mode callbacks', () => {
    setup(1)
    finish('initial', 'initial')
    const c = store.claimDue('task', 1, 'obs', () => false)!
    store.setMode(2, 'off', 'kill')
    expect(() => store.completeRound(c, submission())).toThrow()
    store.setMode(3, 'active', 'resume')
    expect(() => store.completeRound(c, submission())).toThrow()
    db.prepare("UPDATE tasks SET status='canceled'").run()
    expect(() => store.claimDue('task', 1, 'obs2', () => false)).toThrow()
    expect(store.completionBlocker('task')).not.toBeNull()
  })
  it('preserves dispatch rate budgets across store restart', () => {
    setup()
    for (let i = 0; i < 3; i++) {
      const c = store.claimDue('task', 1, `attempt${i}`, () => false, 'initial')!
      store.deferRound(c, new Date(now + 1).toISOString(), 'Wait')
      now += 1
      store = new ReleaseLifecycleStore(db, () => now)
    }
    expect(() => store.claimDue('task', 1, 'attempt4', () => false, 'initial')).toThrow(/額度/)
    expect(store.passedCount('task')).toBe(0)
  })
})
describe('effect durability and controls', () => {
  it('never dispatches an uncertain create twice or changes its payload', () => {
    setup()
    const e = store.ensureEffect('task', 1, 'image_upload', 'asset', { image: 'image' })
    const c = store.claimEffect('task', 1, e.id)!
    store.recoverSendingEffects()
    store = new ReleaseLifecycleStore(db, () => now)
    expect(() => store.claimEffect('task', 1, e.id)).toThrow(/查證/)
    expect(() => store.ensureEffect('task', 1, 'image_upload', 'asset', { image: 'different' })).toThrow()
    store.settleEffect('task', 1, e.id, c.effect.fence, c.modeGeneration, {
      state: 'confirmed',
      remoteId: 'asset',
      readback: { payloadHash: e.payload_hash, subjectDigest: subject.subjectDigest },
    })
    expect(store.claimEffect('task', 1, e.id)).toBeNull()
  })
  it('records late success as uncertain after kill, without granting closure', () => {
    setup()
    const e = store.ensureEffect('task', 1, 'image_upload', 'asset', {})
    const c = store.claimEffect('task', 1, e.id)!
    store.setMode(2, 'off', 'kill')
    store.settleEffect('task', 1, e.id, c.effect.fence, c.modeGeneration, {
      state: 'confirmed',
      remoteId: 'asset',
      readback: { payloadHash: e.payload_hash, subjectDigest: subject.subjectDigest },
    })
    expect(store.effect('task', 1, e.id).state).toBe('uncertain')
    expect(store.completionBlocker('task')).not.toBeNull()
  })
  it('fails closed on absent enrollment, incomplete external readback, and finalization before checks', () => {
    expect(store.completionBlocker('missing')).not.toBeNull()
    setup()
    const e = store.ensureEffect('task', 1, 'final_report', 'final', {})
    expect(() => store.claimEffect('task', 1, e.id)).toThrow()
    const img = store.ensureEffect('task', 1, 'image_upload', 'asset', {})
    const c = store.claimEffect('task', 1, img.id)!
    expect(() =>
      store.settleEffect('task', 1, img.id, c.effect.fence, c.modeGeneration, {
        state: 'confirmed',
        remoteId: 'remote',
        readback: {},
      }),
    ).toThrow()
  })
  it('checks strict minute and hour boundaries and independent write and scope counts', () => {
    setup()
    const put = db.prepare("INSERT INTO release_reservations VALUES(?,?,?,?,?)")
    for (let i = 0; i < 120; i++)
      put.run('old-' + i, 'prior', 'issue', i < 30 ? 'write' : 'read', now - 60000)
    expect(() => store.reserveRemote('task', 1, 'issue')).toThrow(/額度/)
    expect(() => store.reserveRemote('task', 1, 'other', true)).toThrow(/額度/)
    store.reserveRemote('task', 1, 'other')
    now += 3540000
    store.reserveRemote('task', 1, 'issue', true)
  })
  it('persists HTTP budgets, retry-after, auth and invariant circuits', () => {
    setup()
    for (let i = 0; i < 60; i++) store.reserveRemote('task', 1, 'issue')
    store = new ReleaseLifecycleStore(db, () => now)
    expect(() => store.reserveRemote('task', 1, 'issue')).toThrow(/額度/)
    now += 60001
    store.recordRequestFailure('rate_limited', { retryAfterMs: 120000 })
    expect(() => store.reserveRemote('task', 1, 'issue')).toThrow()
    now += 120001
    store.reserveRemote('task', 1, 'issue')
    // Only the typed category latches; a service failure whose label mentions 403 does not.
    store.recordRequestFailure('http_403')
    expect(store.control().circuitReason).toBeNull()
    expect(() => store.recordRequestFailure('Bearer leaked token')).toThrow()
    expect(() => store.recordRequestFailure('x', { category: 'other' as 'auth' })).toThrow()
    store.recordRequestFailure('unsafe_path', { category: 'invariant' })
    store.recordRequestFailure('http_401', { category: 'auth' })
    expect(new ReleaseLifecycleStore(db, () => now).control().circuitReason).toBe('invariant:unsafe_path')
    expect(() => store.setMode(2, 'active', 'repair-without-reset')).toThrow(/熔斷/)
  })
})
describe('hostile input', () => {
  it.each([
    null,
    [],
    {},
    { required: false, rationale: 'x', originalProblem: 'x', criteria: ['x'], slots: [{}] },
    { ...decision(), rationale: 'x'.repeat(4001) },
    { ...decision(1), slots: [{ ...decision(1).slots[0], dueAt: 'tomorrow' }] },
    { ...decision(1), slots: [{ ...decision(1).slots[0], slotId: '../../escape' }] },
  ])('rejects malformed or oversized plans %#', (value) => {
    expect(() => validateObservationDecision(value)).toThrow()
  })
  it('rejects duplicate slots and evidence with invalid dimensions or subject', () => {
    setup()
    const plan = decision(1)
    plan.slots.push(plan.slots[0])
    expect(() => validateObservationDecision(plan)).toThrow()
    for (const bad of [
      { width: 100000, height: 100000 },
      { subjectDigest: 'e'.repeat(64) },
      { mime: 'image/svg+xml' },
      { bytes: 13 * 1024 * 1024 },
    ])
      expect(() => store.registerEvidence({ ...evidence(), ...bad } as LifecycleEvidenceReceipt)).toThrow()
  })
})

it('retains failed attempt, resumes explicitly, and requires a new report for corrected pass', () => {
  setup()
  const c = store.claimDue('task', 1, 'initial', () => false, 'initial')!
  store.completeRound(c, {
    ...submission(),
    result: 'fail',
    checks: [{ name: 'Rows present', result: 'fail', evidenceIds: ['image'] }],
  })
  const failedKey = store.roundReportKey('task', 'initial')
  confirmed('round_report', failedKey)
  store.resumeRound(
    'task',
    1,
    'initial',
    0,
    new Date(now + 60000).toISOString(),
    'Corrective change is deployed; verify same criterion.',
  )
  now += 60000
  const retry = store.claimDue('task', 1, 'initial', () => false, 'initial')!
  store.completeRound(retry, submission())
  expect(store.roundReportKey('task', 'initial')).not.toBe(failedKey)
  expect(store.verificationBlocker('task')).toMatch(/回報/)
  confirmed('round_report', store.roundReportKey('task', 'initial'))
  expect(store.verificationBlocker('task')).toBeNull()
  expect(db.prepare('SELECT outcome FROM release_attempts').all()).toHaveLength(2)
})
it('requires one successful read-only half-open probe after persistent service failures', () => {
  setup()
  for (let i = 0; i < 5; i++) store.recordRequestFailure('service_failure')
  now += 900001
  expect(() => store.reserveRemote('task', 1, 'issue', true)).toThrow(/唯讀/)
  store.reserveRemote('task', 1, 'issue')
  expect(() => new ReleaseLifecycleStore(db, () => now).reserveRemote('task', 1, 'other')).toThrow(/唯讀/)
  store.recordRequestSuccess('other')
  expect(() => store.reserveRemote('task', 1, 'issue', true)).toThrow(/唯讀/)
  store.recordRequestSuccess('issue')
  store.reserveRemote('task', 1, 'issue', true)
})
it('caps report recovery admissions and preserves their leases and rate budget across restart', () => {
  setup()
  store.reserveRecovery('task', 1, 'recovery', () => false)
  expect(() => store.claimDue('task', 1, 'initial', () => false, 'initial')).toThrow(/名額/)
  expect(() => store.reserveRecovery('task', 1, 'other', () => false)).toThrow(/名額/)
  for (let i = 0; i < 2; i++) {
    store.releaseRecovery('task', 'recovery')
    store = new ReleaseLifecycleStore(db, () => now)
    store.reserveRecovery('task', 1, 'recovery', () => false)
  }
  store.releaseRecovery('task', 'recovery')
  expect(() => store.reserveRecovery('task', 1, 'recovery', () => false)).toThrow(/額度/)
})
it('pins final review to accepted results and freezes a plan after finalization begins', () => {
  setup()
  store.setProof('task', 1, 'independent_review', { subjectDigest: subject.subjectDigest })
  finish('initial', 'initial')
  const effect = store.ensureEffect('task', 1, 'final_report', 'final', {})
  expect(() => store.claimEffect('task', 1, effect.id)).toThrow(/收尾驗證/)
  const plan = decision()
  plan.supersessionReason = 'Update rationale'
  expect(() => store.submitPlan('task', 1, 1, plan)).toThrow(/尚未確認|結案/)
  store.setProof('task', 1, 'independent_review', { subjectDigest: subject.subjectDigest })
  expect(store.claimEffect('task', 1, effect.id)).not.toBeNull()
})

it('rejects normalized nonexistent calendar dates rather than silently changing observation windows', () => {
  const plan = decision(1)
  plan.slots[0].dueAt = '2026-02-31T00:00:00Z'
  expect(() => validateObservationDecision(plan)).toThrow(/不存在/)
})

it('expires completion status readback after five minutes and ignores caller supplied confirmation time', () => {
  setup()
  finish('initial', 'initial')
  store.setProof('task', 1, 'independent_review', { subjectDigest: subject.subjectDigest })
  confirmed('final_report', 'final')
  confirmed('complete_issue', 'done')
  now += 300000
  expect(store.completionBlocker('task')).toBeNull()
  now += 1
  expect(store.completionBlocker('task')).toMatch(/過期/)
})
it('retains reconciliation checkpoint when a remote response arrives after mode was killed', () => {
  setup()
  const e = store.ensureEffect('task', 1, 'image_upload', 'asset', {})
  const claim = store.claimEffect('task', 1, e.id)!
  store.checkpointEffect('task', 1, e.id, claim.effect.fence, claim.modeGeneration, {
    assetUrl: 'https://uploads.linear.app/a.png',
  })
  store.setMode(2, 'off', 'kill')
  store.settleEffect('task', 1, e.id, claim.effect.fence, claim.modeGeneration, {
    state: 'confirmed',
    remoteId: 'asset',
    readback: { payloadHash: e.payload_hash, subjectDigest: subject.subjectDigest },
  })
  expect(JSON.parse(store.effect('task', 1, e.id).readback!).assetUrl).toBe('https://uploads.linear.app/a.png')
})

it('does not count one overdue sample twice without distinct historical window evidence', () => {
  setup(2)
  finish('initial', 'initial')
  const first = store.claimDue('task', 1, 'obs', () => false)!
  const sample = submission()
  store.completeRound(first, sample)
  confirmed('round_report', store.roundReportKey('task', first.slotId))
  now += 60000
  const second = store.claimDue('task', 1, 'obs', () => false)!
  expect(() =>
    store.completeRound(second, { ...submission(), windowEvidence: '  ' + sample.windowEvidence.toUpperCase() + '  ' }),
  ).toThrow(/相同樣本/)
  store.completeRound(second, {
    ...submission(),
    windowEvidence: 'Historical query independently covers the second assigned window.',
  })
  expect(store.passedCount('task')).toBe(3)
})

it('rejects untested initial criteria after PASS without changing accepted reports or counts', () => {
  setup()
  finish('initial', 'initial')
  const before = db.prepare("SELECT * FROM release_rounds WHERE slot_id='initial'").get()
  const reportKey = store.roundReportKey('task', 'initial')
  const plan = decision()
  plan.criteria.push('No duplicate rows')
  plan.supersessionReason = 'Additional check discovered.'
  expect(() => store.submitPlan('task', 1, 1, plan)).toThrow(/未涵蓋新增條件/)
  expect(store.lifecycle('task')!.plan_revision).toBe(1)
  expect(db.prepare('SELECT revision FROM release_plans').all()).toEqual([{ revision: 1 }])
  expect(db.prepare("SELECT * FROM release_rounds WHERE slot_id='initial'").get()).toEqual(before)
  expect(store.roundReportKey('task', 'initial')).toBe(reportKey)
  expect(store.passedCount('task')).toBe(1)
  expect(store.verificationBlocker('task')).toBeNull()
})
it('allows a revised initial criterion already covered by accepted PASS evidence', () => {
  setup()
  const claim = store.claimDue('task', 1, 'initial', () => false, 'initial')!
  const result = submission()
  result.checks.push({ name: 'No duplicate rows', result: 'pass', evidenceIds: ['image'] })
  store.completeRound(claim, result)
  const reportKey = store.roundReportKey('task', 'initial')
  confirmed('round_report', reportKey)
  const plan = decision()
  plan.criteria.push('No duplicate rows')
  plan.supersessionReason = 'Document an already tested requirement.'
  expect(store.submitPlan('task', 1, 1, plan)).toEqual({ revision: 2 })
  expect(store.roundReportKey('task', 'initial')).toBe(reportKey)
  expect(store.passedCount('task')).toBe(1)
  expect(store.verificationBlocker('task')).toBeNull()
})
it('blocks a persisted legacy plan with criteria missing from the accepted initial result', () => {
  setup()
  finish('initial', 'initial')
  const plan = decision()
  plan.criteria.push('No duplicate rows')
  plan.supersessionReason = 'Legacy unchecked revision.'
  const lifecycle = store.lifecycle('task')!
  db.prepare('INSERT INTO release_plans VALUES(?,?,?,?)').run(lifecycle.id, 2, JSON.stringify(plan), now)
  db.prepare('UPDATE release_lifecycles SET plan_revision=2 WHERE id=?').run(lifecycle.id)
  expect(store.verificationBlocker('task')).toMatch(/未涵蓋目前計畫/)
  expect(store.completionBlocker('task')).toMatch(/未涵蓋目前計畫/)
})
it('blocks corrupt accepted PASS data whose per-check evidence or result is missing', () => {
  setup()
  finish('initial', 'initial')
  const row = db.prepare("SELECT result FROM release_rounds WHERE slot_id='initial'").get() as { result: string }
  for (const checks of [
    [],
    [{ name: 'Rows present', result: 'blocked', evidenceIds: ['image'] }],
    [{ name: 'Rows present', result: 'pass', evidenceIds: [] }],
  ]) {
    db.prepare("UPDATE release_rounds SET result=? WHERE slot_id='initial'").run(
      JSON.stringify({ ...JSON.parse(row.result), checks }),
    )
    expect(store.verificationBlocker('task')).toMatch(/未涵蓋目前計畫/)
  }
  db.prepare("UPDATE release_rounds SET result='invalid json' WHERE slot_id='initial'").run()
  expect(store.verificationBlocker('task')).toMatch(/未涵蓋目前計畫/)
})

it('revalidates accepted observation checks against their current slot criteria', () => {
  setup(1)
  finish('initial', 'initial')
  finish('observation', 'observation')
  const row = db.prepare("SELECT result FROM release_rounds WHERE slot_id='slot0'").get() as { result: string }
  const result = JSON.parse(row.result)
  result.checks = [{ name: 'Unrelated condition', result: 'pass', evidenceIds: ['image'] }]
  db.prepare("UPDATE release_rounds SET result=? WHERE slot_id='slot0'").run(JSON.stringify(result))
  expect(store.verificationBlocker('task')).toMatch(/未涵蓋目前計畫/)
})

it('closes lease reads before callbacks and rolls back a failed runner probe', () => {
  setup()
  store.reserveRecovery('task', 1, 'recovery', () => false)
  const probe = (id: string) => {
    expect(id).toBe('recovery')
    db.prepare('DELETE FROM release_recovery_leases WHERE visit_id=?').run(id)
    throw new Error('runner lookup interrupted')
  }
  expect(() => store.claimDue('task', 1, 'initial', probe, 'initial')).toThrow('runner lookup interrupted')
  expect(() => store.reserveRecovery('task', 1, 'other', probe)).toThrow('runner lookup interrupted')
  expect(db.prepare('SELECT visit_id FROM release_recovery_leases').pluck().all()).toEqual(['recovery'])
  now += 900000
  expect(() => store.claimDue('task', 1, 'initial', () => true, 'initial')).toThrow(/名額/)
  expect(store.claimDue('task', 1, 'initial', () => false, 'initial')?.visitId).toBe('initial')
})
