'use strict'

const { randomBytes } = require('node:crypto')
const { linear, LinearError } = require('./issues.cjs')

// Linear issues for Atelier tasks, whatever opened them. A connection is one Linear account (a vault item),
// one Atelier project whose tasks it serves, and the team new issues go to. Each task gets its own decision:
// create an issue, link an existing one, or skip.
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
      .map((r) => ({ ...JSON.parse(r.data), id: r.id }))
  const connection = (id) => connections().find((c) => c.id === id)
  const keep = ({ id, ...c }) =>
    db
      .prepare('INSERT INTO linear_connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify(c))
  const decision = (taskId) => {
    const row = db.prepare('SELECT data FROM linear_decisions WHERE task=?').get(taskId)
    return row ? JSON.parse(row.data) : null
  }
  const decide = (c, value) =>
    db
      .prepare('INSERT OR REPLACE INTO linear_decisions VALUES(?,?,?)')
      .run(value.taskId, c.id, JSON.stringify({ ...value, updatedAt: Date.now() }))
  // Vault grants and project grants are shared by connections: one goes back when none uses it.
  const release = (credential) => {
    if (credential && !connections().some((c) => c.credential === credential)) ws.credentials.release(credential)
  }
  const revoke = (projectId) => {
    if (projectId && !connections().some((c) => c.projectId === projectId)) intake.authorize(projectId, false)
  }
  // The value a person replaced in the vault must still be the same Linear account before it writes.
  const seen = new Map()
  async function token(c) {
    const value = await ws.credentials.read(c.credential)
    if (seen.get(c.id) !== value) {
      const person = await linear(value).identity()
      valid(person.org === c.who.org && person.id === c.who.id, '保管庫項目換成了另一個 Linear 帳號，請重新選擇。')
      seen.set(c.id, value)
    }
    return value
  }
  const { allowed } = require('./requests.cjs')
  context.onDispose(require('./operations.cjs').register(context,
    origin => connections().filter(c => allowed(ws, origin, c.credential, [c.projectId]))
      .map(c => ({ ...c, account: c.id, label: [c.who.name, c.who.orgName].filter(Boolean).join(' · ') })),
    token))
  const client = (c) => linear(() => token(c))
  /** The connection whose project has the task, with the task. */
  function locate(taskId) {
    valid(typeof taskId === 'string' && !!taskId.trim() && taskId.length <= 256)
    for (const c of connections()) {
      if (!c.projectId || !c.teamKey) continue
      try {
        return { c, task: intake.status({ projectId: c.projectId, taskId }) }
      } catch {} // Another project's task, or a project that is gone.
    }
    return null
  }
  const working = new Set()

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
        connections: connections().map(({ id, credential, who, projectId, teamKey, assignee }) => ({
          id,
          credential: ws.credentials.describe(credential) || { missing: true },
          who: { name: who.name, orgName: who.orgName },
          projectId: projectId || '',
          teamKey: teamKey || '',
          assignee: assignee || '',
        })),
      }
    },
    /** A new connection, or another vault item for the same Linear account. */
    async connect({ id, credential }) {
      valid(typeof credential === 'string' && !!credential)
      const existing = id === undefined ? null : connection(id)
      valid(id === undefined || existing, '請重新整理連線。')
      try {
        const person = await linear(await ws.credentials.read(credential)).identity()
        if (existing) valid(person.org === existing.who.org && person.id === existing.who.id, '請使用原 Linear 帳號。')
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
    /** The project a connection serves and the team and assignee of the issues it creates. */
    async configure({ id, projectId, teamKey: rawKey, assignee: rawAssignee }) {
      const c = connection(id)
      valid(c, '請重新整理連線。')
      const teamKey = String(rawKey || '').trim().toUpperCase()
      const assignee = String(rawAssignee || '').trim()
      valid(teamKeyPattern.test(teamKey), '請輸入 Linear 團隊代號，例如 ENG。')
      valid(!assignee || /^[a-f0-9-]{36}$/.test(assignee), '負責人請填 Linear 使用者 ID，或留空指派給自己。')
      valid(intake.projects().some((p) => p.id === projectId), '請選擇專案。')
      valid(
        !connections().some((other) => other.id !== id && other.projectId === projectId),
        '這個專案已由另一個 Linear 連線使用。',
      )
      await client(c).teamInfo(teamKey, assignee)
      intake.authorize(projectId, true)
      keep({ ...c, projectId, teamKey, assignee })
      if (c.projectId !== projectId) revoke(c.projectId)
      return { ok: true }
    },
    /** Ends a connection: its settings, its task decisions, and the project and vault grants nobody else uses. */
    disconnect({ id }) {
      const c = connection(id)
      valid(c, '請重新整理連線。')
      db.prepare('DELETE FROM linear_connections WHERE id=?').run(id)
      db.prepare('DELETE FROM linear_decisions WHERE connection=?').run(id)
      revoke(c.projectId)
      release(c.credential)
      seen.delete(id)
      return { ok: true }
    },
    /** What the task section shows. Null when no connection serves the task's project. */
    task({ taskId }) {
      const found = locate(taskId)
      if (!found) return null
      const { c, task } = found
      const record = decision(taskId)
      const bound = issueOf(task.url)
      return {
        taskId,
        teamKey: c.teamKey,
        open: open.includes(task.status),
        state: record?.state === 'linked' || bound ? 'linked' : record?.state || 'none',
        issue: record?.state === 'linked' ? { ticket: record.ticket, url: record.url } : bound,
        error: record?.state === 'failed' ? record.error : null,
        retry: record?.state === 'failed' ? record.action : null,
        busy: working.has(taskId),
      }
    },
    /** Issues of the team whose title contains the query, the task's title by default. */
    async search({ taskId, query }) {
      const found = locate(taskId)
      valid(found)
      const text = String(query ?? found.task.title).trim().slice(0, 80)
      valid(text, '請輸入要搜尋的標題。')
      const issues = await client(found.c).search(found.c.teamKey, text)
      return { issues: issues.filter((x) => !x.canceled).map(({ ticket, title, url }) => ({ ticket, title, url })) }
    },
    async decide({ taskId, action, ticket }) {
      const found = locate(taskId)
      valid(found, '這個任務不在 Linear 連線的專案。')
      const { c, task } = found
      valid(['create', 'link', 'skip', 'undo'].includes(action))
      const record = decision(taskId)
      if (action === 'undo') {
        valid(record?.state === 'skipped' || record?.state === 'failed')
        db.prepare('DELETE FROM linear_decisions WHERE task=?').run(taskId)
        return { ok: true }
      }
      valid(!issueOf(task.url) && record?.state !== 'linked', '這個任務已有 Linear 工單。')
      valid(open.includes(task.status), '只能替進行中或待辦的任務建立工單。')
      valid(!working.has(taskId), '正在處理，請稍後。')
      if (action === 'skip') {
        valid(!record || record.state === 'failed')
        decide(c, { taskId, state: 'skipped' })
        return { ok: true }
      }
      working.add(taskId)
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
          issue = await client(c).lookup(c.teamKey, code)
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
        valid(ws.fromOwnView(), '請從 Linear畫面操作。')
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
