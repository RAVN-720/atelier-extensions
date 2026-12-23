'use strict'

const { createHash, randomBytes } = require('node:crypto')
const { linear, LinearError } = require('./issues.cjs')

// Each account owns its vault grant. A rule maps a team (optionally a Linear
// project) to an Atelier project. Existing single-team rows keep a stable id.
function decode(row) {
  const { projectId, teamKey, assignee, ...account } = JSON.parse(row.data)
  const rules = account.rules ?? (projectId && teamKey
    ? [{ id: row.id, projectId, teamKey, assignee: assignee || '', enabled: true, linearProjectId: '', linearProjectName: '' }]
    : [])
  return { ...account, id: row.id, rules }
}
const label = c => [c.who.name, c.who.orgName].filter(Boolean).join(' · ')
const enabled = c => c.rules.filter(r => r.enabled)
const route = (c, rule) => ({ ...c, ...rule, id: c.id, ruleId: rule.id })
const sourceId = c => createHash('sha256').update(JSON.stringify([c.id, c.ruleId, c.projectId, c.teamKey, c.linearProjectId, c.assignee])).digest('hex')
const stale = '設定已變更，請重新整理後再試。'
const valid = (ok, message = '請確認輸入內容。') => {
  if (!ok) throw new LinearError(message)
}
const open = ['backlog', 'in_progress']
const teamKeyPattern = /^[A-Z][A-Z0-9]{0,12}$/
const ticketPattern = /^[A-Z][A-Z0-9]{0,12}-[1-9]\d*$/
const reasons = {
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
}
/** The issue key in a Linear issue link, e.g. ENG-12 in https://linear.app/acme/issue/ENG-12/title. */
function issueOf(url) {
  const match = typeof url === 'string' && url.match(/^https:\/\/linear\.app\/[^/]+\/issue\/([A-Z][A-Z0-9]*-\d+)(?:[/?#]|$)/)
  return match ? { ticket: match[1], url } : null
}

exports.activate = (context) => {
  const ws = context.workspace
  const intake = ws.intake
  const db = ws.openStore()
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS linear_connections(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS linear_decisions(task TEXT PRIMARY KEY, connection TEXT NOT NULL, data TEXT NOT NULL)`)
  const connections = () =>
    db
      .prepare('SELECT id,data FROM linear_connections ORDER BY rowid')
      .all()
      .map(decode)
  const connection = (id) => connections().find((c) => c.id === id)
  const keep = ({ id, ...c }) =>
    db
      .prepare('INSERT INTO linear_connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify(c))
  const decision = (taskId) => {
    const row = db.prepare('SELECT connection,data FROM linear_decisions WHERE task=?').get(taskId)
    return row ? { accountId: row.connection, ...JSON.parse(row.data) } : null
  }
  const decide = (c, value) =>
    db
      .prepare('INSERT OR REPLACE INTO linear_decisions VALUES(?,?,?)')
      .run(value.taskId, c.id, JSON.stringify({ ...value, sourceId: sourceId(c), updatedAt: Date.now() }))
  // Vault grants and project grants are shared by connections: one goes back when none uses it.
  const release = (credential) => {
    if (credential && !connections().some((c) => c.credential === credential)) ws.credentials.release(credential)
  }
  const revoke = (projectId) => {
    if (projectId && !connections().some((c) => enabled(c).some(r => r.projectId === projectId))) intake.authorize(projectId, false)
  }
  // The value a person replaced in the vault must still be the same Linear account before it writes.
  const seen = new Map()
  async function token(c) {
    const value = await ws.credentials.read(c.credential)
    const item = ws.credentials.describe(c.credential)
    if (c.projectId) valid(item?.scope === 'global' || item?.projectId === c.projectId, '這個保管庫項目無法用於此專案。')
    if (seen.get(c.id) !== value) {
      const person = await linear(value).identity()
      valid(person.org === c.who.org && person.id === c.who.id, '保管庫項目換成了另一個 Linear 帳號，請重新選擇。')
      seen.set(c.id, value)
    }
    return value
  }
  const { allowed } = require('./requests.cjs')
  context.onDispose(require('./operations.cjs').register(context,
    origin => connections().flatMap(c => {
      const rules = enabled(c)
      const projects = rules.map(r => r.projectId)
      // An account with all rules paused/removed must never become global.
      if (!projects.length && (c.rules.length || c.configured)) return []
      if (!allowed(ws, origin, c.credential, projects)) return []
      const revision = rules.filter(r => r.projectId === origin.projectId).map(r => sourceId(route(c, r)))
      return [{ ...c, projectId: projects.length ? origin.projectId : undefined, account: c.id, label: label(c), revision }]
    }), token))
  const client = (c) => linear(() => token(c))
  const working = new Map()
  const editing = new Set()
  const available = id => valid(!editing.has(id) && ![...working.values()].includes(id), '正在處理，請稍後。')

  /** Resolve only the task's project. Never default to the first of several accounts/teams. */
  function locate(taskId) {
    valid(typeof taskId === 'string' && !!taskId.trim() && taskId.length <= 256)
    const sources = connections().flatMap(c => enabled(c).map(r => route(c, r)))
    for (const projectId of new Set(sources.map(c => c.projectId))) {
      try {
        const task = intake.status({ projectId, taskId })
        return { task, choices: sources.filter(c => c.projectId === projectId) }
      } catch {} // Another project's task, or a project that is gone.
    }
    return null
  }
  function pinned(choices, record) {
    if (!record) return
    return choices.find(c => record.sourceId ? sourceId(c) === record.sourceId : c.id === record.accountId && c.ruleId === c.id)
  }
  // A lost response may already represent a real Linear issue. Keep its route
  // recoverable until the same operation finishes. Legacy rows without a sourceId
  // belong to the original single-team rule, whose id is the connection id.
  function requireSettled(c, rule) {
    const current = route(c, rule)
    const pending = db.prepare('SELECT data FROM linear_decisions WHERE connection=?').all(c.id).some(row => {
      const record = JSON.parse(row.data)
      return record.key && ['creating', 'binding', 'failed'].includes(record.state) &&
        pinned([current], { ...record, accountId: c.id })
    })
    valid(!pending, '此規則有尚未完成的工單操作。請先在原任務重試，或暫停這條規則。')
  }
  function select(choices, record, selected) {
    const locked = pinned(choices, record)
    if (record && record.key) valid(locked && (!selected || selected === sourceId(locked)), '請先恢復原本的 Linear 來源。')
    const c = locked ?? (selected ? choices.find(c => sourceId(c) === selected) : choices.length === 1 ? choices[0] : undefined)
    valid(c && (!selected || selected === sourceId(c)), '請選擇 Linear 來源。')
    return c
  }

  /** Records the issue on the task. A retry repeats the same key and payload, so it binds once. */
  async function bind(c, task, record, issue) {
    const notes = 'Linear 工單 ' + issue.ticket + '：' + issue.url
    const input = {
      projectId: c.projectId,
      key: 'linear-tools:' + task.taskId + ':' + issue.uuid,
      title: task.title,
      notes,
      taskId: task.taskId,
      external: { source: 'linear', externalId: issue.uuid, key: issue.ticket, url: issue.url },
    }
    decide(c, { ...record, state: 'binding', ticket: issue.ticket, url: issue.url, uuid: issue.uuid, title: task.title })
    await intake.submit(input)
    decide(c, { ...record, state: 'linked', ticket: issue.ticket, url: issue.url, uuid: issue.uuid, title: task.title })
  }

  const commands = {
    list() {
      return {
        projects: intake.projects().map(({ id, name }) => ({ id, name })),
        connections: connections().map(({ id, credential, who, rules }) => ({
          id,
          credential: ws.credentials.describe(credential) || { missing: true },
          who: { name: who.name, orgName: who.orgName },
          rules,
        })),
      }
    },
    async sources({ id, teamKey, cursor }) {
      const c = connection(id)
      valid(c && (!teamKey || (typeof teamKey === 'string' && teamKeyPattern.test(teamKey))) &&
        (!cursor || (typeof cursor === 'string' && cursor.length < 1024)))
      return client(c).sources(teamKey, cursor)
    },
    /** A new connection, or another vault item for the same Linear account. */
    async connect({ id, credential }) {
      valid(typeof credential === 'string' && !!credential)
      const existing = id === undefined ? null : connection(id)
      valid(id === undefined || existing, '請重新整理連線。')
      try {
        const person = await linear(await ws.credentials.read(credential)).identity()
        if (existing) valid(person.org === existing.who.org && person.id === existing.who.id, '請使用原 Linear 帳號。')
        if (existing) {
          available(id)
          valid(JSON.stringify(existing) === JSON.stringify(connection(id)), stale)
          const item = ws.credentials.describe(credential)
          valid(item?.scope === 'global' || existing.rules.every(r => r.projectId === item?.projectId), '這個保管庫項目無法用於此專案。')
        } else {
          valid(!connections().some(c => c.who.id === person.id && c.who.org === person.org), '這個帳號已連線，請在帳號內新增規則。')
        }
        const next = existing
          ? { ...existing, credential, who: person }
          : { id: 'l' + randomBytes(8).toString('hex'), credential, who: person }
        keep(next)
        seen.delete(next.id)
        if (existing) release(existing.credential)
        return { id: next.id }
      } finally {
        release(credential)
      }
    },
    /** null adds a rule. Omitted ids are from pre-rule clients and are safe only with one or no rules. */
    async configure({ id, ruleId, projectId, teamKey: rawKey, assignee: rawAssignee, linearProjectId = '', enabled: on = true, remove = false }) {
      const c = connection(id)
      valid(c, '請重新整理連線。')
      available(id)
      valid(typeof on === 'boolean' && typeof remove === 'boolean')
      if (ruleId === undefined) {
        valid(!remove && c.rules.length <= 1, stale)
        ruleId = c.rules[0]?.id ?? null
      }
      const previous = c.rules.find(r => r.id === ruleId)
      valid(previous || (ruleId === null && !remove), stale)
      const rules = [...c.rules]
      if (remove) {
        requireSettled(c, previous)
        rules.splice(rules.indexOf(previous), 1)
      } else {
        const teamKey = String(rawKey || '').trim().toUpperCase()
        const assignee = String(rawAssignee || '').trim()
        valid(teamKeyPattern.test(teamKey), '請輸入 Linear 團隊代號，例如 ENG。')
        valid(!assignee || /^[a-f0-9-]{36}$/.test(assignee), '負責人請填 Linear 使用者 ID，或留空指派給自己。')
        valid(typeof linearProjectId === 'string' && (!linearProjectId || /^[a-f0-9-]{36}$/i.test(linearProjectId)), '請選擇 Linear 專案。')
        valid(intake.projects().some((p) => p.id === projectId), '請選擇專案。')
        valid(!rules.some(r => r !== previous && r.projectId === projectId && r.teamKey === teamKey && r.linearProjectId === linearProjectId),
          '這個來源與專案已有規則。')
        const same = previous && previous.teamKey === teamKey && previous.linearProjectId === linearProjectId &&
          previous.projectId === projectId && previous.assignee === assignee
        if (previous && !same) requireSettled(c, previous)
        let linearProjectName = previous?.linearProjectName || ''
        if (on || !same) {
          editing.add(id)
          try {
            const info = await client({ ...c, projectId }).teamInfo(teamKey, assignee, linearProjectId)
            linearProjectName = info.projectName
          } finally {
            editing.delete(id)
          }
        }
        ruleId ??= 'r' + randomBytes(8).toString('hex')
        const rule = { id: ruleId, projectId, teamKey, assignee, enabled: on, linearProjectId, linearProjectName }
        if (previous) rules[rules.indexOf(previous)] = rule
        else rules.push(rule)
        if (on) intake.authorize(projectId, true)
      }
      keep({ ...c, configured: true, rules })
      if (previous) revoke(previous.projectId)
      return { ok: true, ruleId }
    },
    /** Ends a connection: its settings, its task decisions, and the project and vault grants nobody else uses. */
    disconnect({ id }) {
      const c = connection(id)
      valid(c, '請重新整理連線。')
      available(id)
      db.prepare('DELETE FROM linear_connections WHERE id=?').run(id)
      db.prepare('DELETE FROM linear_decisions WHERE connection=?').run(id)
      for (const project of new Set(enabled(c).map(r => r.projectId))) revoke(project)
      release(c.credential)
      seen.delete(id)
      return { ok: true }
    },
    /** What the task section shows. Null when no connection serves the task's project. */
    task({ taskId }) {
      const found = locate(taskId)
      if (!found) return null
      const { choices, task } = found
      const record = decision(taskId)
      const c = pinned(choices, record) ?? (!record?.key && choices.length === 1 ? choices[0] : undefined)
      const orphan = record?.key && !c
      const bound = issueOf(task.url)
      return {
        taskId,
        teamKey: c?.teamKey || '',
        sources: choices.map(c => ({ id: sourceId(c), label: [label(c), c.teamKey, c.linearProjectName].filter(Boolean).join(' · '), teamKey: c.teamKey })),
        sourceId: c ? sourceId(c) : '',
        open: open.includes(task.status),
        state: record?.state === 'linked' || bound ? 'linked' : record?.state || 'none',
        issue: record?.state === 'linked' ? { ticket: record.ticket, url: record.url } : bound,
        error: orphan ? '請先恢復原本的 Linear 來源。' : record?.state === 'failed' ? record.error : null,
        retry: ['creating', 'binding', 'failed'].includes(record?.state) ? record.action : null,
        busy: working.has(taskId),
      }
    },
    /** Issues of the team whose title contains the query, the task's title by default. */
    async search({ taskId, query, sourceId: selected }) {
      const found = locate(taskId)
      valid(found)
      const text = String(query ?? found.task.title).trim().slice(0, 80)
      valid(text, '請輸入要搜尋的標題。')
      const c = select(found.choices, decision(taskId), selected)
      const issues = await client(c).search(c.teamKey, text, c.linearProjectId)
      return { issues: issues.filter((x) => !x.canceled).map(({ ticket, title, url }) => ({ ticket, title, url })) }
    },
    async decide({ taskId, action, ticket, sourceId: selected }) {
      const found = locate(taskId)
      valid(found, '這個任務不在 Linear 連線的專案。')
      const { choices, task } = found
      valid(['create', 'link', 'skip', 'undo'].includes(action))
      const record = decision(taskId)
      if (action === 'undo') {
        valid(record?.state === 'skipped' || (record?.state === 'failed' && !record.key))
        db.prepare('DELETE FROM linear_decisions WHERE task=?').run(taskId)
        return { ok: true }
      }
      valid(!issueOf(task.url) && record?.state !== 'linked', '這個任務已有 Linear 工單。')
      valid(open.includes(task.status), '只能替進行中或待辦的任務建立工單。')
      valid(!working.has(taskId), '正在處理，請稍後。')
      const c = select(choices, record, selected)
      valid(!editing.has(c.id), stale)
      if (record?.key) valid(action === record.action, '請先恢復原本的 Linear 來源。')
      if (action === 'skip') {
        valid(!record || record.state === 'failed')
        decide(c, { taskId, state: 'skipped' })
        return { ok: true }
      }
      working.set(taskId, c.id)
      // An interrupted create or link resumes with the same key, so Linear and Atelier each get it once.
      const resume = ['creating', 'binding'].includes(record?.state) || (record?.state === 'failed' && record.key)
      const base = { taskId, action, key: resume ? record.key : 'task:' + taskId + ':' + Date.now() }
      try {
        let issue
        if (record?.state === 'binding' || (record?.state === 'failed' && record.uuid))
          issue = { ticket: record.ticket, url: record.url, uuid: record.uuid }
        else if (action === 'create') {
          decide(c, { ...base, state: 'creating' })
          const description = '建立自 Atelier 任務。\n\n' + base.key
          issue = await client(c).create(c, base.key, task.title, description, () =>
            valid(decision(taskId)?.state === 'creating'),
          )
        } else {
          const code = String(ticket || '').trim().toUpperCase()
          valid(ticketPattern.test(code), '請輸入工單編號，例如 ' + c.teamKey + '-12。')
          issue = await client(c).lookup(c.teamKey, code, c.linearProjectId)
          valid(!issue.canceled, '這張工單已取消。')
          // An issue already on another task stays there.
          const other = intake.lookup({ projectId: c.projectId, source: 'linear', externalId: issue.uuid })
          valid(!other || other.taskId === taskId, '這張工單已連到另一個任務。')
        }
        await bind(c, task, base, issue)
        return { ok: true }
      } catch (e) {
        const latest = decision(taskId)
        const error = e instanceof LinearError ? e.message : reasons[e?.code] || '無法完成，請確認 Linear 連線後重試。'
        // A write whose result is unknown can be retried with the same key. A link that failed before
        // writing anything leaves nothing to resume.
        if (latest && ['creating', 'binding'].includes(latest.state)) decide(c, { ...latest, state: 'failed', error })
        throw e
      } finally {
        working.delete(taskId)
      }
    },
  }
  for (const [name, run] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input = {}) => {
      try {
        valid(ws.fromOwnView(), '請從 Linear 畫面操作。')
        valid(input && typeof input === 'object')
        return await run(input)
      } catch (e) {
        const message =
          e instanceof LinearError ? e.message : reasons[e?.code] || reasons[e?.message] || '無法處理，請確認連線與設定。'
        throw new context.commands.ValidationError(message)
      }
    })
  context.onDispose(() => db.close())
}
