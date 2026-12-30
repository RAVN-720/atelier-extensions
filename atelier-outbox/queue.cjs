'use strict'

const { createHash, randomUUID, randomBytes } = require('node:crypto')

const { validateMentions } = require('./serialize.cjs')
const { isDM, verified, parseDM, binding } = require('./slack-dm.cjs')
const { createPolicy, knownCategory } = require('./policy.cjs')

const MiB = 1024 * 1024
const minute = 60_000
const hash = value => createHash('sha256').update(value).digest('hex')

function check(condition, message = '請確認輸入內容。') {
  if (!condition) throw new Error(message)
}
function text(value, max = 500, optional = false) {
  if (optional && value == null) return ''
  check(typeof value === 'string' && value.length <= max && (optional || value.trim()) && !value.includes('\0'))
  return value
}

function readFiles(input, existing = []) {
  check(Array.isArray(input) && input.length <= 8, '每則訊息最多附加 8 個檔案。')
  let size = 0
  const ids = new Set()
  return input.map(file => {
    check(file && typeof file === 'object')
    let result
    if (file.id !== undefined) {
      result = existing.find(entry => entry.id === file.id)
      check(result && !ids.has(result.id) && file.dataBase64 === undefined, '附件已變更，請重新整理。')
    } else {
      const name = text(file.name, 255)
      check(!/[\\/\x00-\x1f\x7f]/.test(name) && name !== '.' && name !== '..')
      const mimeType = text(file.mimeType || 'application/octet-stream', 120)
      check(/^[\w.+-]+\/[\w.+-]+$/.test(mimeType))
      const data = Buffer.from(text(file.dataBase64, 4 * MiB), 'base64')
      check(data.length && data.toString('base64') === file.dataBase64, '附件內容不完整。')
      result = { id: randomUUID(), name, mimeType, size: data.length, data }
    }
    ids.add(result.id)
    size += result.size
    check(size <= 3 * MiB, '附件合計不能超過 3 MB。')
    return result
  })
}

function actions(input) {
  check(Array.isArray(input) && input.length <= 12)
  return input.map(({title,body,kind,taskId}) => {
    if (kind !== 'task.notify') return {title:text(title,200),body:text(body,4000)}
    check(typeof taskId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(taskId))
    const fixed = {kind,taskId,title:'通知既有任務',body:'只將原始連結交給同專案任務 '+taskId+' 查閱，不修改工作方向。'}
    check((title == null || title === fixed.title) && (body == null || body === fixed.body))
    return fixed
  })
}

const onlyRequest = draft => !!draft.request && !draft.body.trim() && !draft.actions?.length
// The id is generated here and the text comes only from the reviewer, so nothing an agent wrote reaches the task.
const requestMessage = (id, request) => `審核者核准訊息匣項目 ${id} 時交辦：\n${request}`

function createQueue({ db, notifications, secrets, now = Date.now, dispatch, relay, verifyReceipt, isClosed = () => false, validate, intake, dmAccounts = () => [] }) {
  const instance = randomUUID()
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_requests (
      id TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'pending', claimed TEXT, reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS outbox_requests_pending ON outbox_requests(state) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS outbox_delivery (
      id TEXT PRIMARY KEY, revision INTEGER NOT NULL, owner TEXT NOT NULL, resumed INTEGER NOT NULL,
      check_at INTEGER NOT NULL, proof TEXT, checks INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS outbox_check_at ON outbox_delivery(check_at);
    CREATE TABLE IF NOT EXISTS outbox_items (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, proposal_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, origin TEXT NOT NULL, payload TEXT NOT NULL,
      revision INTEGER NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL,
      due INTEGER, attempted INTEGER, token_hash TEXT, claimed INTEGER, connection_id TEXT,
      reason TEXT NOT NULL DEFAULT '', receipt TEXT NOT NULL DEFAULT '',
      UNIQUE(project_id,task_id,proposal_key)
    );
    CREATE TRIGGER IF NOT EXISTS outbox_clear_delivery AFTER UPDATE OF state ON outbox_items
      WHEN NEW.state <> 'sending' BEGIN DELETE FROM outbox_delivery WHERE id=NEW.id; END;
    CREATE INDEX IF NOT EXISTS outbox_due ON outbox_items(state,due);
    CREATE TABLE IF NOT EXISTS outbox_files (
      item TEXT NOT NULL, id TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY(item,id)
    );
  `)
  // Only a new request for approval emits an event. No queue scan on upgrade.
  let staged, ended = [], unsettled = []
  const reviews = require('./service-notices.cjs').reviewNotices({ notifications, secrets }, now)
  function approval(row) {
    if (notifications?.post && row.state === 'pending') {
      staged = {id:row.id, revision:row.revision}
    }
    return item(row)
  }
  const noticeKey = (row, revision) => hash(JSON.stringify([row.project_id, row.task_id, row.proposal_key, revision]))
  // The payload keeps the revision its notice was posted for, as edits raise the row's own.
  // Call with the row as it was before it was decided, replaced or dismissed.
  function answered(row) {
    if (notifications?.settle && row.state === 'pending') ended.push({kind:'approval',key:noticeKey(row, JSON.parse(row.payload).notice ?? 1)})
  }
  // Only an administrator's call or the delivery tick may settle. A refused one waits for the tick.
  function settle(notices) {
    return notices.filter(notice => {
      try { notifications.settle({memberId:'member_admin',...notice}) }
      catch { return true }
    })
  }
  // Post only after commit. Retry rate limits on the existing delivery tick.
  function postApproval({id,revision}) {
    try {
      const row = get(id)
      if (row.state !== 'pending' || row.revision !== revision || !current(row)) return
      const draft = JSON.parse(row.payload)
      const body = draft.body.trim() || draft.actions?.map(action => action.title).join('、') || draft.title
      // The queue is admin-only. A service recipient is never an Atelier member id.
      notifications.post({ memberId:'member_admin', kind:'approval', key:noticeKey(row, revision), awaits:true,
        title:draft.service + ' · 傳給 ' + draft.recipient + ' 的草稿待核准', body:body.slice(0,4096),
        target:{kind:'view',viewId:'atelier-outbox.panel',params:{draftId:id}} })
    } catch (error) {
      if (error?.code === 'rate_limited') return {id,revision,due:now()+minute}
    }
  }
  function transact(fn) {
    db.exec('BEGIN IMMEDIATE')
    let result
    try {
      result = fn()
      db.exec('COMMIT')
    } catch (err) {
      staged = undefined
      ended = []
      db.exec('ROLLBACK')
      throw err
    }
    if (ended.length) {
      const notices = ended
      ended = []
      unsettled.push(...settle(notices))
    }
    if (staged) {
      const notice = staged
      staged = undefined
      const retry = postApproval(notice)
      if (retry) reviews.defer(retry)
    }
    return result
  }
  const policy = transact(() => createPolicy(db,now))
  function get(id) {
    const row = db.prepare('SELECT * FROM outbox_items WHERE id=?').get(text(id))
    check(row, '找不到訊息。')
    return row
  }
  function current(row) {
    const origin = JSON.parse(row.origin)
    if (!origin.tracked) {
      // Legacy direct messages can still be reviewed and sent with the
      // original account, but missing host receipts never authorize autonomy.
      return !(intake && origin.intakeProposal && policy.describe(row).automatic)
    }
    const { key, target } = origin.intakeProposal
    return intake?.current({projectId:origin.projectId,key,target}) === true
  }
  // The host supplies the Slack recipient. Verify the message key against it,
  // including on old rows that recorded a digest but not the account name.
  function dmAccount(origin, accounts) {
    const proof = origin.intakeProposal
    const dm = parseDM(proof?.target)
    if (!dm) return
    if (proof.recipient) {
      if (!/^T[A-Z0-9]+:[UW][A-Z0-9]+$/.test(proof.recipient)) return
      const [teamId,userId] = proof.recipient.split(':')
      const account = {teamId,userId,workspace:dm.workspace}
      if (binding(account,proof)) return account
    } else return accounts?.find(a => a.projectId === origin.projectId && binding(a,proof))
  }
  const thread = dm => dm.root === dm.ts ? null : dm.root
  function relatedDM(origin, account) {
    const dm = binding(account,origin.intakeProposal)
    if (!dm) return []
    return db.prepare(`SELECT * FROM outbox_items WHERE project_id=? AND task_id=?
      AND json_extract(origin,'$.intakeProposal.packageId')='atelier-slack-triage'`)
      .all(origin.projectId,origin.taskId).flatMap(row => {
        const proof = JSON.parse(row.origin).intakeProposal
        const other = binding(account,proof)
        if (!other || other.channel !== dm.channel || thread(other) !== thread(dm)) return []
        const receipt = row.state === 'sent' && parseDM(row.receipt)
        const through = receipt && receipt.workspace === dm.workspace && receipt.channel === dm.channel &&
          thread(receipt) === thread(dm) && receipt.ts > other.ts ? receipt.ts : other.ts
        return [{row,through}]
      }).sort((a,b) => b.through.localeCompare(a.through))
  }
  function supersede(row) {
    if (row.claimed !== null || !['pending','scheduled','sending'].includes(row.state)) return
    answered(row)
    db.prepare(`UPDATE outbox_items SET state='superseded',revision=revision+1,token_hash=NULL,
      reason='已回覆或有更新的私訊，未執行。' WHERE id=?`).run(row.id)
    policy.failure(row.id)
  }
  // Clean up earlier versions' duplicate proposals, including a DM answered
  // under another message key. Never retry or withdraw a claimed delivery.
  function reconcileDM(origin,account) {
    const [, ...older] = relatedDM(origin,account)
    for (const {row} of older) supersede(row)
  }
  transact(() => {
    // An interrupted wake may already have reached its task. Only a person can retry it.
    db.prepare(`UPDATE outbox_requests SET state='failed',reason='無法確認是否已交給原任務。'
      WHERE state='pending' AND claimed IS NOT NULL`).run()
    const accounts = dmAccounts(), seen = new Set()
    for (const row of db.prepare(`SELECT origin FROM outbox_items WHERE state IN ('pending','scheduled','sending')
      AND claimed IS NULL AND json_extract(origin,'$.intakeProposal.packageId')='atelier-slack-triage'`).all()) {
      const origin = JSON.parse(row.origin)
      const account = dmAccount(origin,accounts)
      if (!account) continue
      const dm = parseDM(origin.intakeProposal.target)
      const key = JSON.stringify([origin.projectId,origin.taskId,account.teamId,account.userId,dm.workspace,dm.channel,thread(dm)])
      if (seen.has(key)) continue
      seen.add(key)
      reconcileDM(origin,account)
    }
  })
  function invalidate() {
    const rows = db.prepare(`SELECT * FROM outbox_items WHERE state IN ('pending','scheduled','sending')
      AND claimed IS NULL AND json_extract(origin,'$.tracked')=1`).all()
    for (const row of rows) if (!current(row)) {
      answered(row)
      db.prepare(`UPDATE outbox_items SET state='superseded', revision=revision+1,token_hash=NULL,
        reason='來源已更新或無法核對，未執行。' WHERE id=?`).run(row.id)
      policy.failure(row.id)
    }
  }
  function reviewerItem(row) {
    const {request = '', notice, ...draft} = JSON.parse(row.payload)
    const outcome = request && row.state === 'sent' && db.prepare('SELECT state,reason FROM outbox_requests WHERE id=?').get(row.id)
    return {...describe(row,draft),request,requestState:outcome?.state || '',requestReason:outcome?.reason || ''}
  }
  // Agent status, revisions, claims and delivery providers never carry a reviewer instruction.
  function item(row) {
    const {request, notice, ...draft} = JSON.parse(row.payload)
    return describe(row,draft)
  }
  function describe(row,draft) {
    const { project, projectId, task, taskId, intakeProposal } = JSON.parse(row.origin)
    if (isDM(draft,intakeProposal)) draft.mode = 'direct'
    return {
      id: row.id, project, projectId, task, taskId, ...draft, ...policy.describe(row),
      revision: row.revision, state: row.state, createdAt: row.created_at,
      ...(row.state === 'sent' && { sentAt: row.claimed ?? row.attempted ?? row.due ?? row.created_at }),
      sendAt: row.due, reason: row.reason, receipt: row.receipt
    }
  }
  function file({ id, fileId }) {
    const meta = item(get(id)).attachments.find(f => f.id === fileId)
    const blob = meta && db.prepare('SELECT data FROM outbox_files WHERE item=? AND id=?').get(id, fileId)
    check(blob && blob.data.length === meta.size, '找不到附件。')
    return { mimeType: meta.mimeType, dataBase64: Buffer.from(blob.data).toString('base64') }
  }
  function attached(row) {
    const value = item(row)
    value.attachments = value.attachments.map(f => ({ ...f, ...file({ id: row.id, fileId: f.id }) }))
    return value
  }
  function payloadFor(id, draft, files) {
    const attachments = files.map(({ id, name, mimeType, size }) => ({ id, name, mimeType, size }))
    const value = { ...draft, attachments }
    if (isDM(value)) {
      check(!files.length, 'Slack 私訊僅支援文字。')
    } else if (value.mode === 'direct') {
      check(!files.length, '直接送出僅支援文字。')
      if (value.body.trim()) validate(value)
    }
    db.prepare('DELETE FROM outbox_files WHERE item=?').run(id)
    for (const f of files) db.prepare('INSERT INTO outbox_files VALUES(?,?,?)').run(id, f.id, f.data)
    return JSON.stringify(value)
  }
  // Only the intake turn or the person's own feedback may write a draft tied to a host-attested message.
  const sourceBound = (origin, draft) => !!(origin.tracked || origin.intakeProposal || draft.bound || isDM(draft))
  function storedFiles(row) {
    return JSON.parse(row.payload).attachments.map(f => ({...f,
      data:db.prepare('SELECT data FROM outbox_files WHERE item=? AND id=?').get(row.id,f.id).data}))
  }
  // The task rewrites its own waiting draft. The new revision voids any click on the old one and never trains or earns a rule.
  function replace(row, source, draft, files, fingerprint) {
    check(row.state === 'pending' && row.claimed === null, '這則訊息已核准或已處理，內容不能再替換。')
    check(!sourceBound(JSON.parse(row.origin), JSON.parse(row.payload)) && !sourceBound(source, draft),
      '這則草稿綁定原訊息來源，不能直接替換，請由訊息匣的修改意見調整。')
    const prior = JSON.parse(row.payload)
    draft.request = prior.request || ''
    draft.notice = prior.notice
    db.prepare(`UPDATE outbox_items SET origin=?,payload=?,fingerprint=?,created_at=?,revision=revision+1,
      due=NULL,attempted=NULL,token_hash=NULL,connection_id=NULL,reason='' WHERE id=?`)
      .run(JSON.stringify(source), payloadFor(row.id, draft, files), fingerprint, now(), row.id)
    policy.edited(row.id)
    return item(get(row.id))
  }
  /** Waiting drafts a run of their task may replace, for the host's prompt and finished-work sweep. */
  function pending(taskId) {
    return db.prepare(`SELECT * FROM outbox_items WHERE state='pending' AND claimed IS NULL AND task_id=COALESCE(?,task_id)
      ORDER BY created_at,rowid`).all(taskId ?? null).flatMap(row => {
      const origin = JSON.parse(row.origin), value = JSON.parse(row.payload)
      if (sourceBound(origin, value)) return []
      const { service, recipient, title, target, context, body, mode } = value
      return [{ id:row.id, taskId:row.task_id, key:row.proposal_key, createdAt:row.created_at, conversationId:origin.conversationId,
        draft:{ service, recipient, title, target, context, body, mode, attachments:value.attachments.map(f => f.name) } }]
    })
  }
  // A later, independently attested message may advance the same draft.
  // Neither an earlier retry nor the previous source's approvals travel with it.
  function followUpDM(source,draft,files,fingerprint) {
    const account = dmAccount(source)
    if (!account) return
    const [latest,...older] = relatedDM(source,account)
    if (!latest) return
    const {row,through} = latest
    const dm = parseDM(draft.target)
    if (through >= dm.ts) return item(row)
    for (const other of older) supersede(other.row)
    // An invalidated source may have been answered outside Atelier. Do
    // not reattach its contents to a fresh question, even across a restart.
    if (row.state !== 'pending' || row.claimed !== null || !current(row)) {
      supersede(row)
      if (['scheduled','sending','attention'].includes(row.state)) draft.risk = 'review'
      return
    }
    // Only uninterrupted intake revisions may replace the person's wording.
    const edited = row.revision !== (JSON.parse(row.origin).intakeRevision ?? 1)
    if (edited) {
      const prior = JSON.parse(row.payload)
      draft.body = prior.body
      draft.request = prior.request || ''
    }
    else source.intakeRevision = row.revision + 1
    draft.notice = row.revision + 1
    answered(row)
    const payload = payloadFor(row.id,draft,files)
    const proof = source.intakeProposal
    policy.edited(row.id)
    db.prepare('DELETE FROM outbox_dm WHERE id=?').run(row.id)
    const created = now()
    db.prepare(`UPDATE outbox_items SET proposal_key=?,origin=?,payload=?,fingerprint=?,created_at=?,revision=revision+1,
      due=NULL,attempted=NULL,token_hash=NULL,connection_id=NULL,reason='' WHERE id=?`)
      .run(proof.key,JSON.stringify(source),payload,fingerprint,created,row.id)
    policy.register(row.id,source.projectId,JSON.parse(payload),proof.key,created,proof,null)
    policy.edited(row.id)
    return approval(get(row.id))
  }
  function propose(origin, input, connectionId) {
    check(input.request === undefined, '只有審核者可以交代原任務。')
    const source = {
      projectId: text(origin.projectId), project: text(origin.project), taskId: text(origin.taskId),
      task: text(origin.task, 4000), conversationId: origin.conversationId ?? null, recordId: origin.recordId ?? null
    }
    const key = text(input.key)
    const draft = {
      service: text(input.service, 100), recipient: text(input.recipient), title: text(input.title),
      target: text(input.target, 4000), context: text(input.context, 8000, true),
      body: text(input.body, 32000, !!input.actions?.length), mode: input.mode ?? 'agent'
    }
    check(['agent', 'direct'].includes(draft.mode))
    if (draft.mode === 'direct') text(draft.body, 32000)
    // Keep fingerprints of existing proposals identical when classification is absent.
    if (['Slack','Google Slides'].includes(draft.service) && (input.category !== undefined || input.risk !== undefined)) {
      draft.category = knownCategory(input.category)
      draft.risk = input.risk === 'low' ? 'low' : 'review'
    }
    // No changing service, key or destination in a DM intake turn. Only
    // authenticated host metadata is stored, never fields supplied by the agent.
    const proof = origin.intakeProposal
    if (proof?.packageId === 'atelier-slack-triage')
      check(draft.service === 'Slack' && proof.key === key && proof.target === draft.target, '請使用原 Slack 來源。')
    if (proof?.packageId === 'atelier-slides-sync')
      check(draft.service === 'Google Slides' && proof.key === key && proof.target === draft.target, '請使用原簡報留言。')
    if (proof?.packageId === 'atelier-notion-sync')
      check(draft.service === 'Notion' && proof.key === key && proof.target === draft.target, '請使用原 Notion 留言。')
    if (proof?.packageId === 'atelier-github-pr')
      check(draft.service === 'GitHub' && draft.mode === 'direct' && proof.key === key && proof.target === draft.target, '請使用原 GitHub 留言，並以 direct 送出。')
    if (proof?.packageId === 'atelier-discord')
      check(draft.service === 'Discord' && draft.mode === 'direct' && proof.key === key && proof.target === draft.target &&
        /^discord:\d+:\d+:\d+$/.test(key) && key === 'discord:' + draft.target.split('/').slice(4).join(':'), '請使用原 Discord 訊息連結及識別碼。')
    if (draft.service === 'Discord') check(draft.mode === 'direct', '請使用 Discord 直接送出。')
    if (proof && ['atelier-slack-triage','atelier-slides-sync','atelier-notion-sync','atelier-github-pr','atelier-discord'].includes(proof.packageId)) {
      const query = {projectId:source.projectId,key,target:draft.target}
      if (/^(slack|slides|notion|github|discord):/.test(key) || intake?.tracked?.(query)) {
        check(intake?.current(query) === true, '來源已更新，請重新閱讀。')
        source.tracked = true
        source.intakeProposal = {packageId:proof.packageId,key,target:proof.target}
        draft.bound = true
      }
    }
    if (input.actions !== undefined) {
      draft.actions = actions(input.actions)
      if (draft.actions.length) check(source.tracked && draft.mode === 'agent' && !isDM(draft,proof))
    }
    if (isDM(draft,proof) && proof) {
      check(verified(draft,proof,key), '請使用原 Slack 私訊的工作區、連結和識別碼。')
      source.intakeProposal = {packageId:proof.packageId,key,target:proof.target}
      if (source.tracked && proof.recipient) {
        source.intakeProposal.recipient = proof.recipient
        check(dmAccount(source), '無法核對原始 Slack 私訊與帳號。')
      }
      if (intake && !source.tracked) draft.risk = 'review'
    }
    const given = readFiles(input.attachments ?? [])
    const identity = files => hash(JSON.stringify([draft, files.map(f => [f.name, f.mimeType, hash(f.data)])]))
    return transact(() => {
      const prior = db.prepare('SELECT * FROM outbox_items WHERE project_id=? AND task_id=? AND proposal_key=?')
        .get(source.projectId, source.taskId, key)
      if (prior) {
        // A rewrite that leaves attachments out keeps the ones already there.
        const files = input.attachments === undefined ? storedFiles(prior) : given
        const fingerprint = identity(files)
        if ([fingerprint, identity(given)].includes(prior.fingerprint)) return item(prior)
        return replace(prior, source, draft, files, fingerprint)
      }
      const fingerprint = identity(given)
      if (source.intakeProposal?.recipient) {
        const existing = followUpDM(source,draft,given,fingerprint)
        if (existing) return existing
      }
      const id = randomUUID()
      const payload = payloadFor(id, draft, given)
      const created = now()
      db.prepare(`INSERT INTO outbox_items
        (id,project_id,task_id,proposal_key,fingerprint,origin,payload,revision,state,created_at)
        VALUES(?,?,?,?,?,?,?,1,'pending',?)`).run(id, source.projectId, source.taskId, key,
        fingerprint, JSON.stringify(source), payload, created)
      policy.register(id, source.projectId, JSON.parse(payload), key, created, source.intakeProposal, connectionId)
      return approval(get(id))
    })
  }
  function editable({ id, revision }, allowed) {
    const row = get(id)
    check(row.revision === revision && allowed.includes(row.state), '訊息已變更，請重新確認。')
    return row
  }
  function save(input) {
    return transact(() => {
      const row = editable(input, ['pending'])
      const draft = JSON.parse(row.payload)
      const existing = storedFiles(row)
      const files = readFiles(input.attachments ?? draft.attachments, existing)
      if (input.request !== undefined) {
        check(typeof input.request === 'string' && input.request.length <= 4000 && !input.request.includes('\0'),
          '指示最多 4000 字，請移除無效字元。')
        draft.request = input.request.trim()
      }
      draft.body = text(input.body, 32000, true)
      if (!draft.body.trim()) draft.body = ''
      delete draft.mentions
      if (input.mentions !== undefined) {
        check(draft.mode === 'direct' && ['GitHub', 'Asana'].includes(draft.service))
        const chips = validateMentions(draft.service.toLowerCase(), draft.body, input.mentions)
        check(chips.every(m => typeof m.scope === 'string' && /^[a-f0-9]{64}$/.test(m.scope)))
        if (chips.length) draft.mentions = chips
      }
      check(current(row), '來源已更新。')
      if (input.actions !== undefined && draft.actions) {
        if (input.actions.length) check(draft.bound && !isDM(draft))
        draft.actions = actions(input.actions)
      }
      const payload = payloadFor(row.id, draft, files)
      db.prepare('UPDATE outbox_items SET payload=?,token_hash=NULL,revision=revision+1 WHERE id=?').run(payload, row.id)
      policy.edited(row.id)
      return reviewerItem(get(row.id))
    })
  }
  function decide({ items, action, sendAt }) {
    return transact(() => {
      check(Array.isArray(items) && items.length && ['schedule','send','cancel'].includes(action))
      const at = now()
      const due = action === 'schedule' ? sendAt : action === 'send' ? at : null
      if (action === 'schedule') check(Number.isSafeInteger(due) && due > at && due <= 8640000000000000, '請選擇未來的時間。')
      const seen = new Set(), domains = new Set()
      const rows = items.map(ref => {
        const row = editable(ref, action === 'cancel' ? ['scheduled'] : ['pending', 'scheduled'])
        check(!seen.has(row.id))
        seen.add(row.id)
        const value = reviewerItem(row)
        if (due !== null) {
          answered(row)
          check(current(row), '來源已更新。')
          if (!value.actions?.length && !value.request) text(value.body, 32000)
        }
        if (due !== null && /slack/i.test(value.service)) {
          domains.add(value.workspace || value.target.match(/^https:\/\/([a-z0-9-]+\.slack\.com)\//)?.[1] || 'unknown')
          check(domains.size === 1, '請分開核准不同 Slack 工作區的訊息。')
        }
        let connection = null
        if (due !== null && value.mode === 'direct' && !onlyRequest(value)) {
          if (isDM(value)) check(verified(value,JSON.parse(row.origin).intakeProposal,row.proposal_key), '無法核對原 Slack 私訊。')
          else validate(value)
          connection = text(ref.connectionId)
          check(!row.connection_id || connection === row.connection_id, '服務連線已變更，請取消原排程再確認。')
        }
        db.prepare('UPDATE outbox_items SET state=?,due=?,connection_id=?,token_hash=NULL,revision=revision+1 WHERE id=?')
          .run(due === null ? 'pending' : 'scheduled', due, connection, row.id)
        if (action === 'send' && onlyRequest(value)) finishRequestOnly(row.id)
        return row
      })
      policy.decisions(rows, action)
      return { items: rows.map(row => reviewerItem(get(row.id))) }
    })
  }
  function scoped(origin, id) {
    const row = get(id)
    check(row.task_id === origin.taskId && row.project_id === origin.projectId, '此訊息屬於其他任務。')
    return row
  }
  function authorized(origin, {id, token}) {
    const row = scoped(origin, id)
    check(!isDM(item(row),JSON.parse(row.origin).intakeProposal), 'Slack 私訊不可由 Agent 領取。')
    check(row.token_hash && row.token_hash === hash(text(token)), '無效的發送授權。')
    return row
  }
  function claim(origin, input) {
    const result = transact(() => {
      const row = authorized(origin, input)
      check(row.state === 'sending' && row.claimed === null && now() < row.attempted + 60 * minute, '此授權已領取或逾時。')
      if (!current(row) || !policy.authorized(row)) {
        finish(row.id, '', '自動核准已失效，請先查看原討論串。')
        return
      }
      db.prepare('UPDATE outbox_items SET claimed=? WHERE id=?').run(now(), row.id)
      const value = attached(row)
      if (value.bound) value.sourceKey = row.proposal_key
      return value
    })
    check(result, '自動核准已失效。')
    return result
  }
  function finish(id, receipt, reason) {
    db.prepare(`UPDATE outbox_items SET state=?,receipt=?,reason=?,revision=revision+1,token_hash=NULL
      WHERE id=? AND state IN ('sending','attention')`).run(receipt ? 'sent' : 'attention', receipt, reason, id)
    if (!receipt) policy.failure(id)
    else enqueueRequest(id)
    return item(get(id))
  }
  // Both completion paths enqueue in the same transaction as the receipt.
  function enqueueRequest(id) {
    db.prepare(`INSERT OR IGNORE INTO outbox_requests(id) SELECT id FROM outbox_items
      WHERE id=? AND state='sent' AND json_extract(payload,'$.request')<>''`).run(id)
  }
  function finishRequestOnly(id) {
    db.prepare(`UPDATE outbox_items SET state='sent',receipt=?,reason='' WHERE id=? AND state='scheduled'`)
      .run(JSON.stringify({requestOnly:true}),id)
    enqueueRequest(id)
  }
  function retryRequest({id}) {
    return transact(() => {
      const row = get(id)
      check(row.state === 'sent' && current(row), '來源已更新。')
      check(db.prepare(`UPDATE outbox_requests SET state='pending',claimed=NULL,reason=''
        WHERE id=? AND state='failed'`).run(id).changes, '請重新確認交辦狀態。')
      return reviewerItem(row)
    })
  }
  async function relayRequests() {
    const pending = db.prepare("SELECT id FROM outbox_requests WHERE state='pending' AND claimed IS NULL LIMIT 20").all()
    for (const {id} of pending) {
      if (isClosed()) return
      // Fence a late completion from an earlier instance, including after a manual retry.
      const claim = randomUUID()
      if (!db.prepare(`UPDATE outbox_requests SET claimed=? WHERE id=? AND state='pending' AND claimed IS NULL`)
        .run(claim,id).changes) continue
      let reason = ''
      try {
        const row = get(id)
        check(current(row), '來源已更新，未交給原任務。')
        // Agent-written fields (title, target, body) stay out: only the reviewer's text is an instruction.
        await relay(JSON.parse(row.origin), requestMessage(id, JSON.parse(row.payload).request))
      } catch (error) {
        reason = /^\p{Script=Han}/u.test(error?.message || '') && error.message.length < 140
          ? error.message : '無法接續原任務，請確認任務狀態。'
      }
      db.prepare(`UPDATE outbox_requests SET state=?,reason=? WHERE id=? AND claimed=? AND state='pending'`)
        .run(reason ? 'failed' : 'done',reason,id,claim)
    }
  }
  function report(origin, input) {
    return transact(() => {
      const row = authorized(origin, input)
      check(row.claimed !== null && Boolean(input.receipt) !== Boolean(input.reason))
      const plan = item(row)
      if (input.receipt && plan.actions?.length) {
        check(Array.isArray(input.actionReceipts) && input.actionReceipts.length === plan.actions.length,
          '請逐項提供驗證紀錄。')
        return finish(row.id, JSON.stringify({receipt:text(input.receipt,4000),
          actions:input.actionReceipts.map(r => text(r,1000))}), '')
      }
      return finish(row.id, input.receipt ? text(input.receipt, 4000) : '', input.reason ? text(input.reason, 2000) : '')
    })
  }

  function claimDirect(row, dm) {
    transact(() => {
      const active = get(row.id)
      check(active.revision === row.revision && active.state === 'sending' && active.claimed === null &&
        active.connection_id && active.connection_id === row.connection_id && active.payload === row.payload &&
        active.origin === row.origin && current(active) && policy.authorized(active))
      check(!isClosed())
      if (dm) check(!db.prepare(`SELECT 1 FROM outbox_dm d JOIN outbox_items i ON d.id=i.id
        WHERE d.source=(SELECT source FROM outbox_dm WHERE id=?) AND (i.claimed IS NOT NULL OR i.state='sent')`).get(row.id))
      const at = now()
      db.prepare('UPDATE outbox_items SET claimed=? WHERE id=?').run(at,row.id)
      // A slow preflight must not consume the window for the POST response.
      check(db.prepare('UPDATE outbox_delivery SET check_at=? WHERE id=? AND revision=?')
        .run(at+2*minute,row.id,row.revision).changes)
    })
  }

  function interrupt(id, reason, token, revision) {
    transact(() => {
      if (revision !== undefined && get(id).revision !== revision) return
      if (token && get(id).token_hash !== hash(token)) return
      const result = db.prepare("UPDATE outbox_items SET state='attention',revision=revision+1,reason=? WHERE id=? AND state='sending'").run(reason,id)
      if (result.changes) policy.failure(id)
    })
  }

  // A claimed delivery may already be visible. Keep only the provider's
  // reference, never a credential, response body or agent handoff token.
  function checkpoint(row, proof) {
    const ref = {id:text(proof.id,100)}
    if (proof.url !== undefined) ref.url = text(proof.url,4000)
    check(db.prepare(`UPDATE outbox_delivery SET proof=?,check_at=? WHERE id=? AND revision=? AND proof IS NULL
      AND EXISTS (SELECT 1 FROM outbox_items WHERE id=? AND state='sending' AND revision=? AND claimed IS NOT NULL)`)
      .run(JSON.stringify(ref),now()+15000,row.id,row.revision,row.id,row.revision).changes)
  }
  const unconfirmed = '無法確認送達，請先查看原討論串。'
  const checking = '已收到服務回覆，正在重新核對送達狀態，請勿重送。'
  function begin(row,at,resumed) {
    const token = item(row).mode === 'agent' ? randomBytes(32).toString('hex') : null
    const revision = row.revision+1
    db.prepare(`UPDATE outbox_items SET state='sending',revision=?,attempted=COALESCE(attempted,?),token_hash=?,reason=''
      WHERE id=?`).run(revision,at,token ? hash(token) : null,row.id)
    db.prepare('INSERT OR REPLACE INTO outbox_delivery(id,revision,owner,resumed,check_at) VALUES(?,?,?,?,?)')
      .run(row.id,revision,instance,+resumed,at+minute)
    return {id:row.id,token,revision}
  }
  // Only deliveries started under this protocol have a reliable pre-write
  // boundary. Older versions did not mark every write, so never replay them.
  const recoverable = `FROM outbox_delivery d JOIN outbox_items i ON i.id=d.id AND i.revision=d.revision
    WHERE i.state='sending' AND d.check_at<=? AND
      (d.proof IS NOT NULL OR (d.owner<>? AND (i.claimed IS NULL OR i.token_hash IS NULL)))`
  function take() {
    return transact(() => {
      const at = now()
      const expired = db.prepare(`UPDATE outbox_items SET state='attention',revision=revision+1,
        reason=CASE state WHEN 'scheduled' THEN '已錯過排程時間，未送出。' ELSE '尚未確認送達，請先查看原討論串。' END
        WHERE (state='scheduled' AND due<?) OR (state='sending' AND attempted<=?) RETURNING id`)
        .all(at - 10 * minute, at - 60 * minute)
      for (const {id} of expired) policy.failure(id)
      const row = db.prepare("SELECT * FROM outbox_items WHERE state='scheduled' AND due<=? ORDER BY due,created_at LIMIT 1").get(at)
      if (row && onlyRequest(JSON.parse(row.payload))) {
        if (current(row)) finishRequestOnly(row.id)
        else invalidate()
        return {stopped:true}
      }
      if (row) return begin(row,at,false)
      const prior = db.prepare(`SELECT i.*,d.resumed,d.proof,d.checks ${recoverable} ORDER BY d.check_at LIMIT 1`).get(at,instance)
      if (!prior) return
      const {id,revision,proof,checks} = prior
      if (proof && checks<2) {
        db.prepare('UPDATE outbox_delivery SET checks=checks+1,check_at=? WHERE id=?').run(at+minute,id)
        return {id,revision,proof,checks:checks+1}
      }
      // Fence off the old callback and token before issuing another wake.
      // Only an unclaimed attempt within the original schedule can resume.
      if (!proof && prior.claimed===null && !prior.resumed && prior.due>=at-10*minute &&
          current(prior) && policy.authorized(prior)) return begin(prior,at,true)
      db.prepare("UPDATE outbox_items SET state='attention',revision=revision+1,token_hash=NULL,reason=? WHERE id=?")
        .run(prior.claimed===null ? '發送前連線中斷，訊息未送出。' : unconfirmed,id)
      policy.failure(id)
      return {stopped:true}
    })
  }
  // A slow task wake must not block the next poll from delivering unrelated replies.
  let delivering = false
  async function tick() {
    if (delivering) return
    delivering = true
    try { await deliveries() } finally { delivering = false }
    if (!isClosed()) await relayRequests()
  }
  async function deliveries() {
    const at = now()
    if (notifications?.post) await reviews.retry(postApproval, isClosed)
    if (unsettled.length) unsettled = settle(unsettled)
    if (!db.prepare("SELECT 1 FROM outbox_items WHERE (state='scheduled' AND due<=?) OR (state='sending' AND attempted<=?) LIMIT 1").get(at,at-60*minute)
      && !db.prepare(`SELECT 1 ${recoverable} LIMIT 1`).get(at,instance)) return
    for (let i = 0; i < 20 && !isClosed(); i++) {
      const attempt = take()
      if (!attempt) break
      if (attempt.stopped) continue
      const { id, token, revision, proof, checks } = attempt
      try {
        const row = get(id)
        const value = attached(row)
        const origin = JSON.parse(row.origin)
        const dm = isDM(value,origin.intakeProposal)
        let result
        if (proof) {
          // Read only. A newer incoming message does not undo a prior post.
          check(row.claimed!==null && value.mode==='direct' && !row.token_hash)
          result = await verifyReceipt({...value,connectionId:row.connection_id,origin},JSON.parse(proof))
        } else {
          check(current(row) && policy.authorized(row), '自動核准已失效。')
          if (dm) check(verified(value,origin.intakeProposal,row.proposal_key) && row.connection_id && !token)
          else if (!token) validate(value)
          result = await dispatch({ ...value, token, connectionId: row.connection_id, origin },
            token ? undefined : () => claimDirect(row,dm), token ? undefined : ref => checkpoint(row,ref))
        }
        if (token) check(result?.pending === true)
        else transact(() => {
          const active = get(id)
          if (active.revision!==revision || active.state!=='sending') return
          if (dm || verifyReceipt) check(active.claimed !== null)
          finish(id, text(result?.receipt, 4000), '')
          if (dm) reconcileDM(origin,dmAccount(origin,dmAccounts()))
        })
      } catch (error) {
        if (isClosed()) return // Leave the claim or receipt for the next instance.
        // Never expose transport exceptions. A stored reference only permits reads.
        const pending = db.prepare('SELECT proof FROM outbox_delivery WHERE id=? AND revision=?').get(id,revision)
        if (pending?.proof && checks!==2 && error?.code!=='receipt_redirect') {
          db.prepare("UPDATE outbox_items SET reason=? WHERE id=? AND revision=? AND state='sending'").run(checking,id,revision)
          continue
        }
        const unsent = !token && verifyReceipt && get(id).claimed===null
        interrupt(id, error?.code === 'target_moved' ? error.message :
          unsent ? '送出前無法核對帳號或原討論串，訊息未送出。' : unconfirmed, token, revision)
      }
    }
  }
  return {
    /** A service operation was approved or refused here. */
    reviewed(key) { if (notifications?.settle) unsettled.push(...settle([{kind:'operation',key}])) },
    propose, pending, save, retryRequest, decide, tick, claim, report, file, reviews,
    interrupted(id, token) {
      const row = get(id)
      if (!token || row.token_hash !== hash(token) || row.state!=='sending') return
      if (row.claimed===null && db.prepare(`UPDATE outbox_delivery SET owner='',check_at=?
        WHERE id=? AND revision=? AND resumed=0 AND owner<>''`).run(now()+30000,id,row.revision).changes) return
      interrupt(id, row.claimed===null ? '原任務未能領取訊息，訊息未送出。' :
        '無法確認原任務的執行結果，請先查看原討論串。', token)
    },
    proof: id => JSON.parse(get(id).origin).intakeProposal,
    learning: input => transact(() => policy.learning(input)),
    list: () => transact(() => {
      invalidate()
      return { learning: policy.list(), items: policy.items().map(reviewerItem) }
    }),
    dismiss(input) {
      return transact(() => {
        const row = editable(input,['pending'])
        answered(row)
        db.prepare("UPDATE outbox_items SET revision=revision+1,state='dismissed',token_hash=NULL WHERE id=?").run(row.id)
        policy.edited(row.id)
        return item(get(row.id))
      })
    },
    feedback(input) {
      return transact(() => {
        const row = editable(input,['pending'])
        check(current(row))
        const feedback = text(input.feedback,3000)
        const token = randomBytes(32).toString('hex')
        db.prepare(`UPDATE outbox_items SET revision=revision+1,token_hash=?,reason=? WHERE id=?`)
          .run(hash(token),feedback,row.id)
        policy.edited(row.id)
        return {origin:JSON.parse(row.origin),id:row.id,token,feedback}
      })
    },
    revise(origin,input) {
      check(input.request === undefined, '只有審核者可以交代原任務。')
      return transact(() => {
        const row = scoped(origin,input.id)
        check(row.state==='pending' && current(row) && row.token_hash===hash(text(input.token)))
        const draft = JSON.parse(row.payload)
        if (input.actions !== undefined) {
          check(draft.bound && !isDM(draft))
          draft.actions = actions(input.actions)
        }
        draft.body = text(input.body,32000,!!draft.actions?.length)
        delete draft.mentions
        draft.notice = row.revision + 1
        answered(row)
        db.prepare(`UPDATE outbox_items SET revision=revision+1,token_hash=NULL,reason='',payload=? WHERE id=?`)
          .run(JSON.stringify(draft),row.id)
        return approval(get(row.id))
      })
    },
    status: (origin, { id }) => item(scoped(origin, id))
  }
}

module.exports = { createQueue, onlyRequest }
