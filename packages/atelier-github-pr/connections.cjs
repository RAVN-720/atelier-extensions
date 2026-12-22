'use strict'
const { randomUUID } = require('node:crypto')
const { createGitHub, GitHubError } = require('./github.cjs')
const { createStore, covers, round, triggers } = require('./sync.cjs')
const { parsePull, readPullRequest } = require('./pull-request.cjs')

const interval = 5 * 60_000
const requestsPerRound = 600
/** Errors a person fixes by connecting again or picking another item. */
const reauth = new Set(['unauthorized', 'other_account', 'oauth_reauth', 'oauth_not_connected', 'credential_not_granted', 'credential_not_found'])
const reasons = {
  unauthorized: 'GitHub 不接受這個憑證，請重新連接或更換。',
  other_account: '這個憑證屬於另一個 GitHub 帳號，請新增連線。',
  not_github: '請選擇 GitHub 的連線或權杖。',
  not_token: '這個保管庫項目不是有效的權杖。',
  not_personal: '這個憑證讀不到 GitHub 帳號，請使用你本人的權杖。',
  oauth_reauth: 'GitHub 授權已失效，請重新連接。',
  oauth_not_connected: '這個 GitHub 帳號的連線已移除，請重新連接。',
  oauth_app_missing: '管理員移除了 Atelier 的 GitHub 設定，請管理員到 設定 → 憑證 → 連線應用程式 重新設定。',
  credential_not_granted: '請重新連接或重新選擇憑證。',
  credential_not_found: '保管庫項目已刪除，請重新連接或重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
  rate_limited: 'GitHub 的讀取額度用完，額度恢復後會繼續。',
  not_found: 'GitHub 找不到這個 PR，或這個連線不能讀取它。',
  forbidden: '這個 GitHub 連線沒有讀取權限。',
  file_not_found: '這個 PR 沒有這個檔案。',
  thread_not_found: '這個 PR 沒有這個審查討論。',
}
const explain = (e) => reasons[e?.code] || '目前無法讀取 GitHub，稍後會重試。'

exports.activateConnections = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const closing = new AbortController()
  /** Rounds and list refreshes under way, by connection. Changing or removing the connection aborts them. */
  const running = new Map(), listing = new Map(), statuses = new Map()
  let closed = false, pending = 0
  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }

  const all = () => db.prepare('SELECT data FROM connections ORDER BY rowid').all().map((r) => JSON.parse(r.data))
  const read = (id) => JSON.parse(db.prepare('SELECT data FROM connections WHERE id=?').get(String(id))?.data ?? 'null')
  const save = (c) =>
    db.prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(c.id, JSON.stringify(c))
  function transact(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  /** Keeps the database open while `work` runs, also past disposal. */
  async function hold(work) {
    pending++
    try {
      return await work()
    } finally {
      if (!--pending && closed) db.close()
    }
  }

  /** The broker's connection behind a handle; null for a vault item with a token. */
  const broker = (credential) => {
    try {
      return ws.oauth.connection(credential)
    } catch {
      return null
    }
  }
  /** Tokens are asked for at each use: a broker token changes every few hours, a vault item whenever the person edits it. */
  function client(credential, signal, budget) {
    const app = !!broker(credential)
    let saved
    return createGitHub({
      signal: signal ? AbortSignal.any([closing.signal, signal]) : closing.signal,
      budget,
      token: app
        ? async (fresh) => (await ws.oauth.accessToken(credential, fresh ? { fresh: true } : undefined)).token
        : (fresh) => (fresh ? Promise.reject(new GitHubError('unauthorized')) : (saved ??= vaultToken(credential))),
    })
  }
  async function vaultToken(credential) {
    const value = (await ws.credentials.read(credential)).trim()
    if (!/^[!-~]{1,8192}$/.test(value) || value.startsWith('{')) throw new GitHubError('not_token')
    return value
  }

  /** Handles and project access are shared by all connections, so each goes away only with its last user. */
  function settle(before) {
    const rows = all()
    if (before.projectId && !rows.some((c) => c.enabled && c.projectId === before.projectId)) ws.intake.authorize(before.projectId, false)
    if (before.credential && !rows.some((c) => c.credential === before.credential)) ws.credentials.release(before.credential)
  }

  async function sync(id, signal) {
    const config = read(id)
    if (closed || !config?.enabled) return
    const store = createStore(db, id)
    const paused = store.get('retryAt')
    if (paused > Date.now()) return void statuses.set(id, { ...statuses.get(id), retryAt: paused })
    const alive = () => !closed && !!read(id)?.enabled && read(id).revision === config.revision
    try {
      const result = await round({
        client: client(config.credential, signal, requestsPerRound), app: !!broker(config.credential),
        store, config, intake: ws.intake, alive,
        onLogin: (login) => save({ ...read(id), login }),
      })
      if (!alive()) return
      store.set('retryAt', null)
      statuses.set(id, { at: Date.now(), delivered: result.delivered })
    } catch (e) {
      if (!alive()) return
      if (e.code === 'rate_limited') store.set('retryAt', e.retryAt ?? Date.now() + 60_000)
      statuses.set(id, { ...statuses.get(id), retryAt: e.code === 'rate_limited' ? store.get('retryAt') : null,
        error: e.code === 'rate_limited' ? null : explain(e), reauth: reauth.has(e.code) })
    }
  }
  function run(id) {
    const current = running.get(id)
    if (current) return
    const controller = new AbortController(), revision = read(id)?.revision
    running.set(id, controller)
    hold(() => sync(id, controller.signal)).catch(() => {}).finally(() => {
      running.delete(id)
      if (closed) return
      const now = read(id)
      // The round of a removed connection may have written after the removal.
      if (!now) createStore(db, id).clear()
      else if (now.enabled && now.revision !== revision) run(id)
    })
  }
  const runAll = () => {
    for (const c of all()) if (c.enabled) run(c.id)
  }
  /** Reads the account's repository list again, for a person who just changed it on GitHub. */
  function refresh(id) {
    if (!listing.has(id))
      listing.set(id, hold(async () => {
        const { credential, account, revision } = read(id)
        const github = client(credential)
        if ((await github.user()).account !== account) throw new GitHubError('other_account')
        const found = await github.repositories(!!broker(credential))
        const config = closed ? null : read(id)
        if (config?.revision !== revision) return
        const store = createStore(db, id)
        transact(() => {
          store.list(found, Date.now())
          if (config.enabled) store.cover(config, Date.now())
        })
      }).finally(() => listing.delete(id)))
    return listing.get(id)
  }

  const timer = setInterval(runAll, interval)
  timer.unref()
  runAll()
  context.onDispose(() => {
    clearInterval(timer)
    closed = true
    closing.abort()
    if (!pending) db.close()
  })

  function describe(c) {
    const { id, login, projectId, workflowId, enabled, credential } = c
    const link = broker(credential), item = ws.credentials.describe(credential), status = statuses.get(id)
    const rows = createStore(db, id).repositories()
    const gone = !item || item.available === false, lost = gone || (link && link.status !== 'ok')
    return {
      id, login, projectId, workflowId, enabled, all: c.all, repositories: c.repositories, triggers: c.triggers, bots: c.bots,
      kind: link ? 'oauth' : 'token',
      credential: link ? null : item,
      installUrl: link?.installUrl ?? null,
      reauth: lost || !!status?.reauth,
      error: gone ? reasons.credential_not_found : lost ? reasons.oauth_reauth : (status?.error ?? null),
      available: rows.filter((r) => r.missing === null).map((r) => ({ id: r.id, name: r.name, private: r.private })),
      /** Covered repositories that cannot be read: gone from the account's list, or refused on the last read. */
      unreadable: rows.filter((r) => covers(c, r.id) && (r.missing !== null || (enabled && r.error))).map((r) => ({ id: r.id, name: r.name, retry: r.missing === null && r.error === 'failed' })),
      synced: status?.at ?? null,
      delivered: status?.delivered ?? null,
      retryAt: status?.retryAt > Date.now() ? status.retryAt : null,
      busy: running.has(id),
    }
  }

  const commands = {
    list: () => ({ projects: ws.intake.projects(), connections: all().map(describe) }),
    /** A GitHub account, authorized either way. The same account again replaces its authorization; `id` pins the account. */
    async connect({ id, credential }) {
      const item = ws.credentials.describe(credential)
      if (!item) invalid(reasons.credential_not_granted)
      try {
        const link = broker(credential)
        if (link && link.provider !== 'github') throw new GitHubError('not_github')
        const github = client(credential)
        const person = await github.user().catch((e) => {
          throw e.code === 'forbidden' ? new GitHubError('not_personal') : e
        })
        const found = await github.repositories(!!link).catch((e) => {
          if (['unauthorized', 'offline'].includes(e.code)) throw e
          return null
        })
        if (closed) return
        const pinned = id === undefined ? null : read(id)
        if (id !== undefined && !pinned) throw new GitHubError('credential_not_granted')
        if (pinned && pinned.account !== person.account) throw new GitHubError('other_account')
        const previous = pinned ?? all().find((c) => c.account === person.account)
        const project = ws.intake.projects().some((p) => p.id === item.projectId) ? item.projectId : null
        const next = previous
          ? { ...previous, ...person, credential, revision: previous.revision + 1 }
          : {
              id: randomUUID(), ...person, credential, projectId: project, workflowId: null, enabled: false, all: true, repositories: [],
              triggers: { own: true, mention: true, review: true }, bots: false, since: {}, revision: 1,
            }
        save(next)
        if (found) createStore(db, next.id).list(found, Date.now())
        // The pause was the old credential's.
        createStore(db, next.id).set('retryAt', null)
        statuses.delete(next.id)
        running.get(next.id)?.abort()
        if (previous) settle(previous)
        run(next.id)
        return { id: next.id }
      } catch (e) {
        if (!closed) settle({ credential })
        invalid(explain(e))
      }
    },
    configure({ id, projectId, workflowId, enabled, all: every, repositories, triggers: chosen, bots }) {
      const previous = read(id)
      const project = ws.intake.projects().find((p) => p.id === projectId)
      if (!previous) invalid('請重新整理連線。')
      if (typeof enabled !== 'boolean' || !project) invalid('請選擇專案。')
      if (workflowId && !project.workflows.some((w) => w.id === workflowId)) invalid('請選擇這個專案的工作流程。')
      const ids = Array.isArray(repositories) ? [...new Set(repositories)] : null
      const store = createStore(db, id)
      const known = new Set([...store.repositories().map((r) => r.id), ...previous.repositories])
      if (typeof every !== 'boolean' || !ids?.every((n) => known.has(n))) invalid('請重新選擇儲存庫。')
      if (!every && enabled && !ids.length) invalid('請選擇至少一個儲存庫。')
      if (typeof bots !== 'boolean' || !triggers.every((name) => typeof chosen?.[name] === 'boolean')) invalid('請重新選擇開任務的時機。')
      if (enabled && !triggers.some((name) => chosen[name])) invalid('請至少開啟一個開任務的時機。')
      const now = Date.now(), resumed = enabled && !previous.enabled
      const since = { ...previous.since }
      for (const name of triggers) if (chosen[name] && (resumed || !previous.triggers[name])) since[name] = now
      if (bots && (resumed || !previous.bots)) since.bots = now
      const next = {
        ...previous, projectId, workflowId: workflowId || null, enabled, all: every, repositories: ids,
        triggers: Object.fromEntries(triggers.map((name) => [name, chosen[name]])), bots, since, revision: previous.revision + 1,
      }
      if (enabled) ws.intake.authorize(projectId, true)
      transact(() => {
        save(next)
        // Nothing written before sync was turned on opens a task, and a repository chosen later starts at its own moment.
        if (enabled) {
          store.cover(next, now)
          if (resumed) store.restart(now)
        }
      })
      settle(previous)
      statuses.delete(id)
      running.get(id)?.abort()
      if (enabled) run(id)
    },
    disconnect({ id }) {
      const previous = read(id)
      if (!previous) return
      db.prepare('DELETE FROM connections WHERE id=?').run(id)
      statuses.delete(id)
      running.get(id)?.abort()
      settle(previous)
      createStore(db, id).clear()
    },
    sync({ id }) {
      if (read(id)?.enabled) run(id)
    },
    async repositories({ id }) {
      if (!read(id)) return
      try {
        await refresh(id)
      } catch (e) {
        if (!closed) invalid(explain(e))
      }
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從 設定 → GitHub 操作。')
      return (await handler(input || {})) ?? { ok: true }
    })

  /** A task reads a pull request with its own project's connection. The result never carries a token. */
  context.commands.register(context.id + '.agent.read', async (input) => {
    if (closed) invalid('GitHub 擴充已停用。')
    const { projectId } = ws.currentTask()
    const { url, thread, file, offset } = input || {}
    const target = parsePull(url)
    if (!target) invalid('請提供 GitHub PR 網址。')
    if (thread !== undefined && (!Number.isSafeInteger(thread) || thread <= 0)) invalid('thread 必須是審查留言的編號。')
    if (file !== undefined && (typeof file !== 'string' || !file || file.length > 4096)) invalid('file 必須是檔案路徑。')
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || file === undefined)) invalid('offset 只能搭配 file 使用。')
    const name = target.name.toLowerCase()
    let refusal = '這個專案的 GitHub 連線不包含這個儲存庫，請到 設定 → GitHub 檢查。'
    return hold(async () => {
      for (const c of all()) {
        if (!projectId || c.projectId !== projectId) continue
        const repository = createStore(db, c.id).repositories().find((r) => r.missing === null && covers(c, r.id) && r.name.toLowerCase() === name)
        if (!repository) continue
        try {
          return await readPullRequest(client(c.credential, undefined, 60), { ...target, repositoryId: repository.id }, { thread, file, offset })
        } catch (e) {
          refusal = explain(e)
        }
      }
      invalid(refusal)
    })
  })
}
