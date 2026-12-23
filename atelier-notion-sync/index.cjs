'use strict'
const { randomUUID } = require('node:crypto')
const { createNotion } = require('./notion.cjs')
const { createStore, round } = require('./sync.cjs')

const interval = 5 * 60_000
const reasons = {
  unauthorized: 'Notion 權杖無效，請更換保管庫項目。',
  restricted_resource: 'Notion 權杖沒有讀取留言的權限。',
  personal_token_required: '請選擇你本人的 Notion 權杖。',
  other_account: '這個權杖屬於另一個 Notion 帳號，請新增連線。',
  connected: '這個 Notion 帳號已經連線。',
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 Notion，稍後會重試。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const controller = new AbortController()
  const running = new Map(), statuses = new Map()
  let closed = false
  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }

  const all = () => db.prepare('SELECT data FROM connections ORDER BY rowid').all().map((r) => JSON.parse(r.data))
  const read = (id) => JSON.parse(db.prepare('SELECT data FROM connections WHERE id=?').get(String(id))?.data ?? 'null')
  const save = (c) =>
    db.prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(c.id, JSON.stringify(c))
  const client = async (credential) => createNotion({ token: await ws.credentials.read(credential), signal: controller.signal })

  /** Connections share the package's grants, so one goes away only with the last connection that uses it. */
  function settle(before) {
    const rows = all()
    if (before.projectId && !rows.some((c) => c.enabled && c.projectId === before.projectId))
      ws.intake.authorize(before.projectId, false)
    if (before.credential && !rows.some((c) => c.credential === before.credential)) ws.credentials.release(before.credential)
  }

  async function sync(id) {
    const config = read(id)
    if (closed || !config?.enabled) return
    try {
      const result = await round({
        client: await client(config.credential),
        store: createStore(db, id),
        config,
        intake: ws.intake,
        // Pausing, removing or changing the connection ends its running round.
        alive: () => !closed && !!read(id)?.enabled && read(id).revision === config.revision,
      })
      statuses.set(id, { ...result, at: Date.now() })
    } catch (e) {
      if (!closed) statuses.set(id, { ...statuses.get(id), error: explain(e) })
    }
  }
  function finish(id) {
    running.delete(id)
    if (!closed) {
      // A round that ended for a removed connection may have written after the removal.
      if (!read(id)) createStore(db, id).clear()
    } else if (!running.size) db.close()
  }
  function run(id) {
    if (!running.has(id)) running.set(id, sync(id).finally(() => finish(id)))
  }
  const runAll = () => {
    for (const c of all()) if (c.enabled) run(c.id)
  }
  const timer = setInterval(runAll, interval)
  timer.unref()
  runAll()
  context.onDispose(() => {
    clearInterval(timer)
    closed = true
    controller.abort()
    if (!running.size) db.close()
  })

  const { allowed } = require('./requests.cjs')
  context.onDispose(require('./operations.cjs').register(context,
    origin => all().filter(c => allowed(ws, origin, c.credential, [c.projectId]))
      .map(c => ({ ...c, account: c.id, owner: c.account, label: [c.name, c.workspace].filter(Boolean).join(' · ') })),
    async c => {
      const token = await ws.credentials.read(c.credential)
      const person = await createNotion({ token, signal: controller.signal }).identify()
      if (person.account !== c.owner || person.workspace !== c.workspace) invalid(reasons.other_account)
      return 'Bearer ' + token
    }))

  const commands = {
    list: () => ({
      projects: ws.intake.projects(),
      connections: all().map(({ id, name, workspace, projectId, workflowId, enabled, credential }) => ({
        id, name, workspace, projectId, workflowId, enabled,
        credential: ws.credentials.describe(credential),
        status: statuses.get(id) ?? null,
        busy: running.has(id),
      })),
    }),
    /** A new connection, or another vault item for the same Notion account. */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      let person
      try {
        person = await (await client(credential)).identify()
        if (closed) return
        const same = (c) => c.account === person.account && c.workspace === person.workspace
        const previous = id === undefined ? null : read(id)
        if (id !== undefined && !previous) throw { code: 'credential_not_granted' }
        if (previous && !same(previous)) throw { code: 'other_account' }
        if (!previous && all().some(same)) throw { code: 'connected' }
        const project = ws.intake.projects().some((p) => p.id === item.projectId) ? item.projectId : null
        const next = previous
          ? { ...previous, ...person, credential, revision: previous.revision + 1 }
          : { id: randomUUID(), ...person, credential, projectId: project, workflowId: null, enabled: false, revision: 1 }
        save(next)
        statuses.delete(next.id)
        if (previous) settle(previous)
        run(next.id)
      } catch (e) {
        if (!closed) settle({ credential })
        invalid(explain(e))
      }
    },
    configure({ id, projectId, workflowId, enabled }) {
      const previous = read(id)
      const project = ws.intake.projects().find((p) => p.id === projectId)
      if (!previous) invalid('請重新整理連線。')
      if (typeof enabled !== 'boolean' || !project) invalid('請選擇專案。')
      if (workflowId && !project.workflows.some((w) => w.id === workflowId)) invalid('請選擇這個專案的工作流程。')
      if (enabled) ws.intake.authorize(projectId, true)
      save({ ...previous, projectId, workflowId: workflowId || null, enabled, revision: previous.revision + 1 })
      settle(previous)
      statuses.delete(id)
      if (enabled) run(id)
    },
    disconnect({ id }) {
      const previous = read(id)
      if (!previous) return
      db.prepare('DELETE FROM connections WHERE id=?').run(id)
      statuses.delete(id)
      settle(previous)
      if (!running.has(id)) createStore(db, id).clear()
    },
    sync({ id }) {
      if (read(id)?.enabled) run(id)
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 Notion設定操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
