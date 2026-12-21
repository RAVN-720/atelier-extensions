'use strict'
const { randomUUID } = require('node:crypto')
const { authorizedUser, openDrive } = require('./drive.cjs')
const { prepare, createStore, round } = require('./sync.cjs')

const interval = 5 * 60_000
/** Where version 1 kept its only connection's credentials. */
const savedSecret = 'oauth'
const reasons = {
  invalid_item: '保管庫項目需要含有 client_id、client_secret 和 refresh_token 的 Google 授權 JSON。',
  unauthorized: 'Google 授權已失效，請更換保管庫項目。',
  scope: '這個 Google 授權沒有 Drive 唯讀權限（drive.readonly）。',
  other_account: '這個授權屬於另一個 Google 帳號，請新增連線。',
  connected: '這個 Google 帳號已經連線。',
  connection_removed: '請重新整理連線。',
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 Google 簡報，稍後會重試。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  prepare(db)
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
  /** A connection from version 1 uses its saved credentials until the person picks a vault item. */
  const open = async (credential) =>
    openDrive(
      credential ? authorizedUser(await ws.credentials.read(credential)) : await ws.secrets.read(savedSecret),
      controller.signal,
    )

  // Deliveries and settings changes take turns: two connections to one project never hand over the same
  // comment twice, and a comment on its way arrives before its connection moves.
  let turn = Promise.resolve()
  const inTurn = (work) => {
    const next = turn.then(work)
    turn = next.catch(() => {})
    return next
  }

  /** Connections share the package's grants, so one goes away only with the last connection that uses it. */
  function settle(before) {
    const rows = all()
    if (before.projectId && !rows.some((c) => c.enabled && c.projectId === before.projectId))
      ws.intake.authorize(before.projectId, false)
    if (rows.some((c) => c.credential === before.credential)) return
    if (before.credential) ws.credentials.release(before.credential)
    else ws.secrets.remove(savedSecret)
  }

  async function sync(config) {
    const { id, projectId, revision } = config
    const alive = () => !closed && !!read(id)?.enabled && read(id).revision === revision
    try {
      const result = await round({
        client: await open(config.credential),
        store: createStore(db, id),
        config,
        intake: ws.intake,
        shared: all().some((c) => c.id !== id && c.enabled && c.projectId === projectId),
        alive,
        deliver: inTurn,
      })
      if (alive()) statuses.set(id, { ...result, at: Date.now() })
    } catch (e) {
      if (alive()) statuses.set(id, { ...statuses.get(id), error: explain(e) })
    }
  }
  /** A change during a round ends it and starts another with the new settings. */
  async function syncCurrent(id) {
    for (let done; !closed; ) {
      const config = read(id)
      if (!config?.enabled || config.revision === done) return
      await sync(config)
      done = config.revision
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
    if (!running.has(id)) running.set(id, syncCurrent(id).finally(() => finish(id)))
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

  const commands = {
    list: () => ({
      projects: ws.intake.projects().map(({ id, name }) => ({ id, name })),
      connections: all().map(({ id, email, projectId, enabled, owned, personal, credential }) => ({
        id, email, projectId, enabled, owned, personal,
        saved: !credential,
        credential: credential ? ws.credentials.describe(credential) : null,
        status: statuses.get(id) ?? null,
        busy: running.has(id),
      })),
    }),
    /** A new connection, or another vault item for the same Google account. */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      try {
        const { account, email } = await open(credential)
        if (closed) return
        const previous = id === undefined ? null : read(id)
        if (id !== undefined && !previous) throw { code: 'connection_removed' }
        if (previous && previous.account !== account) throw { code: 'other_account' }
        if (!previous && all().some((c) => c.account === account)) throw { code: 'connected' }
        const project = ws.intake.projects().some((p) => p.id === item.projectId) ? item.projectId : null
        const next = previous
          ? { ...previous, email, credential, revision: previous.revision + 1 }
          : { id: randomUUID(), account, email, credential, projectId: project, enabled: false, owned: false, personal: false, revision: 1 }
        save(next)
        statuses.delete(next.id)
        if (previous) settle(previous)
        run(next.id)
      } catch (e) {
        if (!closed) settle({ credential })
        invalid(explain(e))
      }
    },
    /**
     * Enabling starts at this moment. A change while enabled keeps every read position, so nothing is lost
     * or delivered again; files that only the new project or scope adds start now.
     */
    configure: ({ id, projectId, enabled, owned, personal }) =>
      inTurn(() => {
        const previous = closed ? null : read(id)
        if (!previous) invalid(reasons.connection_removed)
        const revision = previous.revision + 1
        if (enabled === false) save({ ...previous, enabled, revision })
        else {
          if (![enabled, owned, personal].every((v) => typeof v === 'boolean')) invalid('請重新整理設定。')
          if (!ws.intake.projects().some((p) => p.id === projectId)) invalid('請選擇專案。')
          ws.intake.authorize(projectId, true)
          const now = Date.now()
          const wider = (owned && !previous.owned) || (personal && !previous.personal)
          const next = { ...previous, projectId, enabled, owned, personal, revision }
          if (!previous.enabled) {
            createStore(db, id).restart()
            Object.assign(next, { watchSince: now, scopeSince: now })
          }
          if (projectId !== previous.projectId) next.watchSince = now
          if (wider) next.scopeSince = now
          save(next)
        }
        settle(previous)
        statuses.delete(id)
        run(id)
      }),
    disconnect: ({ id }) =>
      inTurn(() => {
        const previous = closed ? null : read(id)
        if (!previous) return
        db.prepare('DELETE FROM connections WHERE id=?').run(id)
        statuses.delete(id)
        settle(previous)
        if (!running.has(id)) createStore(db, id).clear()
      }),
    sync({ id }) {
      run(id)
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 Google 簡報留言設定操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
