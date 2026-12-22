'use strict'

const { randomUUID } = require('node:crypto')
const google = require('./google.cjs')
const calendar = require('./calendar.cjs')

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3'
const CHECK_EVERY = 6 * 3600_000
const FIRST_CHECK = 60_000
const REFRESH_MARGIN = 60_000
const NEW = 'new'

const tokenKey = (id) => 'token.' + id
const pendingKey = (target) => 'pending.' + target

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const cache = new Map()
  let closed = false

  const invalid = (message) => {
    throw new context.commands.ValidationError(message)
  }
  const all = () => db.prepare('SELECT data FROM connections ORDER BY rowid').all().map((r) => JSON.parse(r.data))
  const read = (id) => JSON.parse(db.prepare('SELECT data FROM connections WHERE id=?').get(String(id))?.data ?? 'null')
  const save = (c) =>
    db.prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(c.id, JSON.stringify(c))
  const update = (id, patch) => {
    const current = read(id)
    if (current) save({ ...current, ...patch })
  }
  const projects = () => ws.intake.projects()

  /** Picking an item twice gives the same handle, so it goes back only when nothing uses it. */
  async function release(credential) {
    if (!credential || all().some((c) => c.credential === credential)) return
    for (const target of [NEW, ...all().map((c) => c.id)])
      if ((await ws.secrets.read(pendingKey(target)))?.credential === credential) return
    ws.credentials.release(credential)
  }
  async function client(credential) {
    let value
    try {
      value = await ws.credentials.read(credential)
    } catch (e) {
      throw new google.GoogleError(google.MESSAGES[e?.code] ? e.code : 'credential_not_granted', { reauth: true })
    }
    return google.parseClient(value)
  }
  const explain = (e) => (e instanceof google.GoogleError ? e.message : google.MESSAGES.failed)

  // ---- Access tokens: in memory only; the refresh token stays in the package's encrypted secrets.

  /** A fresh access token for a connection, or the reason it cannot have one (stored on the connection). */
  async function accessToken(id, stale) {
    const cached = cache.get(id)
    if (cached?.value && cached.value !== stale && Date.now() < cached.expiresAt - REFRESH_MARGIN) return cached.value
    if (cached?.refreshing) return cached.refreshing
    const refreshing = (async () => {
      const connection = read(id)
      if (!connection) throw new google.GoogleError('failed', { message: '這個 Google 連線已移除。' })
      try {
        const grant = await ws.secrets.read(tokenKey(id))
        if (!grant?.refreshToken) throw new google.GoogleError('expired', { reauth: true })
        const app = await client(connection.credential)
        if (app.clientId !== grant.clientId) throw new google.GoogleError('client_changed', { reauth: true })
        const token = await google.refresh({ client: app, refreshToken: grant.refreshToken, ...options })
        if (closed) throw new google.GoogleError('failed')
        cache.set(id, token)
        update(id, { reauth: false, error: null, checkedAt: Date.now() })
        return token.value
      } catch (e) {
        cache.delete(id)
        if (!closed && read(id)) update(id, { reauth: !!e.reauth || !!read(id).reauth, error: explain(e) })
        throw e
      }
    })()
    cache.set(id, { refreshing })
    try {
      return await refreshing
    } finally {
      if (cache.get(id)?.refreshing === refreshing) cache.delete(id)
    }
  }

  /**
   * A Calendar request function for the connection: paths resolve against the Calendar API and stay under the primary
   * calendar's events. A 401 refreshes the token and tries once more (Google wrote nothing). Other failures reject with
   * Google's status and short reason only.
   */
  function transport(id) {
    return async function request(path, method = 'GET', body) {
      if (typeof path !== 'string' || !path.startsWith(calendar.EVENTS) || /[\\\s#]|\.\./.test(path)) throw new Error('Invalid Google path')
      const url = new URL(CALENDAR_API + path)
      if (url.href !== CALENDAR_API + path || !['GET', 'POST'].includes(method)) throw new Error('Invalid Google request')
      let token = await accessToken(id)
      for (let attempt = 0; ; attempt++) {
        const result = await google.call(url.href, {
          method,
          headers: {
            Authorization: 'Bearer ' + token,
            Accept: 'application/json',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }, options)
        if (result.ok) {
          update(id, { usedAt: Date.now() })
          return result.body
        }
        if (result.status === 401 && attempt === 0) {
          token = await accessToken(id, token)
          continue
        }
        const reason = google.reasonOf(result.body)
        const error = new google.GoogleError('failed', { status: result.status, reason, message: 'Google 日曆回應 ' + result.status + (reason ? ' ' + reason : '') })
        if (result.status === 403 && /insufficient|scope/i.test(reason ?? '')) {
          update(id, { reauth: true, error: '這個連線沒有日曆權限，請重新授權。' })
        }
        throw error
      }
    }
  }

  /** The connection a draft goes out with: the project's, narrowed by account when several share the project. */
  function choose({ projectId, account }) {
    if (typeof projectId !== 'string' || !projectId) throw new google.GoogleError('failed', { message: '請指定專案。' })
    const email = account ? String(account).toLowerCase() : null
    const matches = all().filter((c) => c.projectId === projectId && (!email || c.email === email))
    if (!matches.length)
      throw new google.GoogleError('failed', { message: email ? '這個專案沒有連線 ' + email + '。' : '這個專案沒有連線的 Google 帳號。' })
    if (matches.length > 1) throw new google.GoogleError('failed', { message: '這個專案連了多個 Google 帳號，請指定 account。' })
    const [connection] = matches
    if (connection.reauth) throw new google.GoogleError('expired', { reauth: true, message: connection.error || google.MESSAGES.expired })
    if (!google.grantedCapabilities(connection.scopes).includes('calendar'))
      throw new google.GoogleError('failed', { message: '這個連線沒有日曆權限，請重新授權。' })
    return connection
  }
  function connect(input) {
    if (closed) throw new google.GoogleError('failed', { message: 'Google 擴充已停止。' })
    const connection = choose(input ?? {})
    return { connection: { id: connection.id, email: connection.email }, request: transport(connection.id) }
  }

  context.features.register('google-outbox', {
    contractVersion: 1,
    actions: [calendar.ACTION],
    execute: (input) => calendar.execute(input, connect),
    connect,
    write: calendar.write,
  })

  // ---- Background check: a lapsed grant shows up in settings before an invite needs it.

  async function checkAll() {
    for (const c of all()) {
      if (closed) return
      if (c.reauth) continue
      await accessToken(c.id).catch(() => {})
    }
  }
  const first = setTimeout(checkAll, FIRST_CHECK)
  const timer = setInterval(checkAll, CHECK_EVERY)
  first.unref?.()
  timer.unref?.()
  context.onDispose(() => {
    closed = true
    clearTimeout(first)
    clearInterval(timer)
    controller.abort()
    cache.clear()
    db.close()
  })

  // ---- Settings commands.

  async function pendingOf(target) {
    const pending = await ws.secrets.read(pendingKey(target))
    if (!pending) return null
    if (Date.now() >= pending.expiresAt) {
      ws.secrets.remove(pendingKey(target))
      await release(pending.credential)
      return null
    }
    return { expiresAt: pending.expiresAt, url: pending.url, credential: ws.credentials.describe(pending.credential) }
  }

  function describe(c) {
    const granted = google.grantedCapabilities(c.scopes)
    return {
      id: c.id,
      email: c.email,
      projectId: c.projectId,
      credential: ws.credentials.describe(c.credential),
      capabilities: granted.map((name) => google.CAPABILITIES[name].label),
      state: c.reauth ? 'reauth' : !c.projectId ? 'project' : 'ready',
      error: c.error ?? null,
      connectedAt: c.connectedAt,
      usedAt: c.usedAt ?? null,
    }
  }

  const commands = {
    async list() {
      const connections = []
      for (const c of all()) connections.push({ ...describe(c), pending: await pendingOf(c.id) })
      return { projects: projects().map(({ id, name }) => ({ id, name })), connections, pending: await pendingOf(NEW) }
    },

    /** Opens an authorization: a new connection with a picked OAuth client, or again for an existing one. */
    async begin({ id, credential }) {
      const connection = id === undefined ? null : read(id)
      if (id !== undefined && !connection) invalid('請重新整理連線。')
      const item = credential ?? connection?.credential
      if (!item || !ws.credentials.describe(item)) invalid(google.MESSAGES.credential_not_granted)
      const target = connection ? connection.id : NEW
      const previous = await ws.secrets.read(pendingKey(target))
      let app
      try {
        app = await client(item)
      } catch (e) {
        await release(item)
        invalid(explain(e))
      }
      const capabilities = connection?.capabilities ?? [...google.DEFAULT_CAPABILITIES]
      const { url, pending } = google.authorization({ client: app, capabilities, loginHint: connection?.email })
      await ws.secrets.write(pendingKey(target), { ...pending, credential: item, url })
      if (previous?.credential && previous.credential !== item) await release(previous.credential)
      return { url }
    },

    /** Finishes it with the address the browser could not load. */
    async finish({ id, address }) {
      const connection = id === undefined ? null : read(id)
      if (id !== undefined && !connection) invalid('請重新整理連線。')
      const target = connection ? connection.id : NEW
      const stored = await ws.secrets.read(pendingKey(target))
      let pending
      try {
        pending = google.checkPending(stored)
      } catch (e) {
        if (stored) {
          ws.secrets.remove(pendingKey(target))
          await release(stored.credential)
        }
        invalid(explain(e))
      }
      let granted, kept = false
      try {
        const code = google.parseRedirect(address, pending)
        const app = await client(pending.credential)
        granted = await google.exchange({ client: app, pending, code, ...options })
        if (closed) return
        if (!granted.refreshToken) throw new google.GoogleError('no_refresh')
        if (connection && connection.sub !== granted.sub)
          throw new google.GoogleError('failed', { message: '這是另一個 Google 帳號（' + granted.email + '）。要連這個帳號，請新增連線。' })
        if (!connection && all().some((c) => c.sub === granted.sub))
          throw new google.GoogleError('failed', { message: '這個 Google 帳號已經連線（' + granted.email + '）。' })
        const next = connection
          ? { ...connection, email: granted.email, credential: pending.credential, clientId: app.clientId, scopes: granted.scopes,
              capabilities: pending.capabilities, reauth: false, error: null, connectedAt: Date.now(), checkedAt: Date.now() }
          : { id: randomUUID(), sub: granted.sub, email: granted.email, credential: pending.credential, clientId: app.clientId,
              scopes: granted.scopes, capabilities: pending.capabilities, reauth: false, error: null,
              projectId: projects().some((p) => p.id === ws.credentials.describe(pending.credential)?.projectId)
                ? ws.credentials.describe(pending.credential).projectId : null,
              connectedAt: Date.now(), checkedAt: Date.now() }
        const old = connection ? await ws.secrets.read(tokenKey(connection.id)) : null
        await ws.secrets.write(tokenKey(next.id), { version: 1, refreshToken: granted.refreshToken, clientId: app.clientId, sub: granted.sub })
        save(next)
        kept = true
        ws.secrets.remove(pendingKey(target))
        cache.set(next.id, granted.access)
        if (old?.refreshToken && old.refreshToken !== granted.refreshToken) await google.revoke(old.refreshToken, options)
        if (connection && connection.credential !== pending.credential) await release(connection.credential)
        return { id: next.id, email: next.email }
      } catch (e) {
        // A grant no connection keeps goes back to Google at once.
        if (granted?.refreshToken && !kept) await google.revoke(granted.refreshToken, options)
        // A spent code or a refused account ends this authorization; a wrong address can be pasted again.
        if (!kept && (granted || ['code_used', 'access_denied', 'consent_failed', 'identity_missing'].includes(e?.code))) {
          ws.secrets.remove(pendingKey(target))
          await release(pending.credential)
        }
        invalid(explain(e))
      }
    },

    async cancel({ id }) {
      const target = id === undefined ? NEW : String(id)
      const stored = await ws.secrets.read(pendingKey(target))
      ws.secrets.remove(pendingKey(target))
      if (stored?.credential) await release(stored.credential)
    },

    configure({ id, projectId }) {
      const connection = read(id)
      if (!connection) invalid('請重新整理連線。')
      if (!projects().some((p) => p.id === projectId)) invalid('請選擇專案。')
      save({ ...connection, projectId })
    },

    async disconnect({ id }) {
      const connection = read(id)
      if (!connection) return
      const grant = await ws.secrets.read(tokenKey(id))
      const pending = await ws.secrets.read(pendingKey(id))
      db.prepare('DELETE FROM connections WHERE id=?').run(id)
      ws.secrets.remove(tokenKey(id))
      ws.secrets.remove(pendingKey(id))
      cache.delete(id)
      await release(connection.credential)
      if (pending?.credential) await release(pending.credential)
      if (grant?.refreshToken) await google.revoke(grant.refreshToken, options)
    },
  }
  for (const [name, handler] of Object.entries(commands))
    context.commands.register(context.id + '.' + name, async (input) => {
      if (closed || !ws.fromOwnView()) invalid('請從設定 → Google 操作。')
      return (await handler(input || {})) ?? { ok: true }
    })
}
