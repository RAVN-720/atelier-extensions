'use strict'

const replies = require('./acknowledgments.cjs')
const review = /[?？]|\b(?:credentials?|pass(?:word|code)s?|otp|secrets?|tokens?|keys?|sensitive|private data|confidential|personal data|medical|diagnos\w*|health|hospital|illness|sick|leave|pto|time off|hr|security|financ\w*|payroll|bank|salary|payments?|refunds?|contracts?|legal|approv\w*|permissions?|decisions?|commit\w*|promise\w*|deadlines?|deploy\w*|releases?|incidents?|urgent|uncertain|ambiguous|unsure|attachments?)\b|密碼|金鑰|敏感|機密|隱私|個資|醫療|病歷|診斷|健康|生病|住院|請假|休假|病假|特休|人事|人資|資安|財務|薪資|薪水|付款|轉帳|匯款|退款|合約|法律|核准|批准|授權|權限|決定|決策|承諾|期限|上線|部署|緊急|不確定|附件/iu
const threshold = 3
const grace = 60_000

function knownCategory(value) {
  return typeof value === 'string' && Object.hasOwn(replies,value) ? value : 'other'
}
function fresh(key, source, at) {
  // The DM intake supplies a stable key and a Slack timestamp in microseconds.
  // This is an eligibility filter. The delivery turn must still re-read Slack.
  if (!/^slack-dm-[0-9a-f]{64}$/.test(key)) return false
  const age = at * 1000 - Number(source.split('/').at(-1))
  return age >= 0 && age <= 3600000000
}
function classify(draft,key,at,proof) {
  if (draft.service !== 'Slack' || draft.mode !== 'agent') return
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.slack\.com)\/archives\/(D[A-Z0-9]{5,24})\/p([1-9]\d{15})(?:\?thread_ts=([1-9]\d{9}\.\d{6})(?:&cid=\2)?)?$/.exec(draft.target)
  if (!match || match[0] !== draft.target || match[1] === 'app.slack.com') return
  const [, workspace, channel, stamp, thread] = match
  const source = workspace + '/' + channel + '/' + stamp
  const category = knownCategory(draft.category)
  const safe = proof?.packageId === 'atelier-slack-triage' && proof.key === key && proof.target === draft.target
    && fresh(key,source,at) && draft.risk === 'low' && category !== 'other' && replies[category].includes(draft.body)
    && !draft.attachments.length && (!thread || thread.replace('.', '') <= stamp)
    && ![draft.title, draft.recipient, draft.context].some(s => review.test(s.normalize('NFKC')))
  return { workspace, source, category, risk: safe ? 'low' : 'review', eligible: !!safe }
}

// All mutations run under the queue's BEGIN IMMEDIATE, including resets on
// delivery failure. The source key deliberately omits task, project and query.
function createPolicy(db,now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_learning (
      projectId TEXT NOT NULL, workspace TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(projectId,workspace)
    );
    CREATE TABLE IF NOT EXISTS outbox_dm (
      id TEXT PRIMARY KEY, projectId TEXT NOT NULL, workspace TEXT NOT NULL, source TEXT NOT NULL,
      category TEXT NOT NULL, risk TEXT NOT NULL, eligible INTEGER NOT NULL,
      automatic INTEGER NOT NULL DEFAULT 0, sample INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS outbox_dm_source ON outbox_dm(source);
    CREATE INDEX IF NOT EXISTS outbox_dm_scope ON outbox_dm(projectId,workspace,category);
  `)
  const lookup = db.prepare('SELECT * FROM outbox_dm WHERE id=?')
  const scope = db.prepare('SELECT * FROM outbox_learning WHERE projectId=? AND workspace=?')
  const counts = db.prepare(`SELECT category,count(*) AS n FROM outbox_dm
    WHERE projectId=? AND workspace=? AND sample=1 GROUP BY category`)
  function summary({projectId,workspace,enabled}) {
    const streaks = {availability:0, received:0, thanks:0}
    for (const {category,n} of counts.all(projectId,workspace)) streaks[category] = n
    return {projectId,workspace,enabled:!!enabled,streaks}
  }
  function reset({projectId,workspace,category}) {
    const args = [projectId, workspace, category ?? null]
    const filter = 'projectId=? AND workspace=? AND category=COALESCE(?,category)'
    db.prepare('UPDATE outbox_dm SET sample=0 WHERE sample=1 AND ' + filter).run(...args)
    // Stop a queued wake that has not claimed the message yet. A claimed
    // message may already be visible, so never move it back to pending.
    const revoked = db.prepare(`UPDATE outbox_items SET state='pending',due=NULL,revision=revision+1,
        attempted=NULL,token_hash=NULL WHERE (state='scheduled' OR (state='sending' AND claimed IS NULL))
        AND id IN (SELECT id FROM outbox_dm WHERE automatic=1 AND ${filter}) RETURNING id`).all(...args)
    for (const {id} of revoked) db.prepare('UPDATE outbox_dm SET automatic=0,eligible=0 WHERE id=?').run(id)
  }
  function learning({projectId,workspace,enabled}) {
    if (typeof enabled !== 'boolean' || typeof projectId !== 'string' || typeof workspace !== 'string' ||
        !scope.get(projectId,workspace)) throw new Error('請確認專案與 Slack 工作區。')
    if (!enabled) reset({projectId,workspace})
    db.prepare('UPDATE outbox_learning SET enabled=? WHERE projectId=? AND workspace=?').run(+enabled,projectId,workspace)
    return summary(scope.get(projectId,workspace))
  }
  function register(id, projectId, draft, key, createdAt, proof) {
    const meta = classify(draft,key,createdAt,proof)
    if (!meta) return
    const {workspace,source,category,risk,eligible} = meta
    db.prepare('INSERT OR IGNORE INTO outbox_learning(projectId,workspace) VALUES(?,?)').run(projectId, workspace)
    const prior = db.prepare('SELECT * FROM outbox_dm WHERE source=? LIMIT 1').get(source)
    db.prepare('INSERT INTO outbox_dm(id,projectId,workspace,source,category,risk,eligible) VALUES(?,?,?,?,?,?,?)')
      .run(id,projectId,workspace,source,category,risk,Number(eligible && !prior))
    if (createdAt === undefined) return // Upgrade: index old sources, never enroll or reschedule them.
    if (prior) {
      db.prepare('UPDATE outbox_dm SET eligible=0 WHERE source=?').run(source)
      reset(prior)
    }
    if (!eligible || prior) return reset({projectId,workspace,category})
    const rule = summary(scope.get(projectId,workspace))
    if (!rule.enabled || rule.streaks[category] < threshold) return
    db.prepare('UPDATE outbox_dm SET automatic=1 WHERE id=?').run(id)
    db.prepare("UPDATE outbox_items SET state='scheduled',due=? WHERE id=?").run(createdAt + grace,id)
  }
  for (const row of db.prepare(`SELECT id,project_id,payload FROM outbox_items
      WHERE json_extract(payload,'$.service')='Slack' AND id NOT IN (SELECT id FROM outbox_dm)`).all()) {
    register(row.id,row.project_id,JSON.parse(row.payload))
  }

  function decisions(rows, action) {
    const resets = [], counted = new Set()
    for (const row of rows) {
      const meta = lookup.get(row.id)
      if (!meta) continue
      db.prepare('UPDATE outbox_dm SET automatic=0 WHERE id=?').run(row.id)
      if (!meta.eligible || !fresh(row.proposal_key,meta.source,now()) || action !== 'send' || row.state !== 'pending' || row.revision !== 1) {
        db.prepare('UPDATE outbox_dm SET eligible=0 WHERE id=?').run(row.id)
        resets.push(meta)
        continue
      }
      // One confirmation is one decision per group, even for a large batch.
      const group = JSON.stringify([meta.projectId,meta.workspace,meta.category])
      if (counted.has(group)) continue
      counted.add(group)
      const rule = summary(scope.get(meta.projectId,meta.workspace))
      if (rule.enabled && rule.streaks[meta.category] < threshold)
        db.prepare('UPDATE outbox_dm SET sample=1 WHERE id=?').run(row.id)
    }
    // An exception within a batch takes precedence over every sample in that group.
    resets.forEach(reset)
  }
  function failure(id) {
    const meta = lookup.get(id)
    if (meta) reset(meta)
  }
  function describe(row) {
    const meta = row.workspace === undefined ? lookup.get(row.id) : row
    return {workspace:meta?.workspace ?? '', category:meta?.category ?? 'other', risk:meta?.risk ?? 'review',
      automatic:!!meta?.automatic, eligible:!!meta?.eligible && fresh(row.proposal_key,meta.source,now())}
  }
  return {
    learning, register, decisions, failure, describe,
    items: () => db.prepare(`SELECT i.*,d.workspace,d.source,d.category,d.risk,d.automatic,d.eligible
      FROM outbox_items i LEFT JOIN outbox_dm d ON i.id=d.id ORDER BY i.created_at DESC,i.rowid DESC`).all(),
    authorized(row) {
      const meta = lookup.get(row.id)
      if (!meta?.automatic) return true
      const draft = classify(JSON.parse(row.payload),row.proposal_key,now(),JSON.parse(row.origin).intakeProposal)
      const rule = scope.get(row.project_id,meta.workspace)
      return !!(meta.eligible && draft?.eligible && meta.projectId === row.project_id && draft.category === meta.category &&
        draft.source === meta.source && rule?.enabled && summary(rule).streaks[meta.category] >= threshold)
    },
    list: () => db.prepare('SELECT * FROM outbox_learning ORDER BY projectId,workspace').all().map(summary),
    edited(id) {
      db.prepare("UPDATE outbox_dm SET eligible=0,risk='review' WHERE id=?").run(id)
      failure(id)
    }
  }
}
module.exports = {createPolicy,knownCategory}
