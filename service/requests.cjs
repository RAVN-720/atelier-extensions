'use strict'
const { randomUUID, createHash } = require('node:crypto')

const ttl = 24 * 60 * 60 * 1000
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Only package-defined reads bypass review. Preserve the original operation digest
// so existing account bindings remain valid across the policy upgrade.
exports.register = function register(context, { connections, operations, prepare, execute, readPosts = [] }) {
  const reads = new Set(operations.filter(op => op.method === 'GET' ||
    (op.method === 'POST' && readPosts.includes(op.operation))).map(op => op.operation))
  const { workspace: ws, commands, id } = context
  let db, closed = false
  const check = (ok, message = '請確認操作內容與帳號。') => {
    if (!ok) throw new commands.ValidationError(message)
  }
  const current = () => {
    check(!closed && ws.currentTask, '請更新 Atelier，並從有效的任務提出要求。')
    return ws.currentTask()
  }
  const store = () => {
    check(!closed && ws.openStore)
    if (!db) {
      db = ws.openStore()
      db.exec(`CREATE TABLE IF NOT EXISTS service_requests (
        id TEXT PRIMARY KEY, task TEXT NOT NULL, project TEXT NOT NULL, nonce TEXT NOT NULL,
        origin TEXT NOT NULL, payload TEXT, fingerprint TEXT NOT NULL, account TEXT NOT NULL, label TEXT NOT NULL,
        binding TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created INTEGER NOT NULL,
        UNIQUE(task, project, nonce))`)
      // Never repeat a write whose response may have been lost during a restart.
      db.exec("UPDATE service_requests SET state='uncertain' WHERE state='sending'")
    }
    db.prepare("UPDATE service_requests SET state='expired', result=NULL, payload=NULL WHERE created<? AND state NOT IN ('sending','expired')").run(Date.now() - ttl)
    return db
  }
  const visible = async (origin) => (await connections(origin)).filter(c =>
    typeof c.account === 'string' && c.account && typeof c.credential === 'string' && c.credential &&
      (!c.projectId || c.projectId === origin.projectId))
  const version = digest(operations)
  const binding = (c) => digest([version, c.account, c.credential, c.projectId || null, c.revision ?? null])
  const label = (c) => String(c.label || c.account)
  const result = (row) => ({ id: row.id, state: row.state, ...(row.result ? { result: JSON.parse(row.result) } : {}) })
  const register = (name, fn) => commands.register(id + '.' + name, async (input = {}) => {
    try { return await fn(input) }
    catch (error) {
      if (error instanceof commands.ValidationError) throw error
      check(false)
    }
  })

  register('agent.operations', async () => {
    const accounts = await visible(current())
    return { operations, accounts: accounts.map(c => ({ account: c.account, label: label(c) })) }
  })
  register('agent.request', async (input) => {
    const origin = current()
    check(Object.keys(input).every(name => ['account', 'operation', 'key', 'path', 'query', 'body'].includes(name)))
    check(typeof input.key === 'string' && input.key.trim() && input.key.length <= 200)
    check(typeof input.operation === 'string' && input.operation && JSON.stringify(input).length <= 128000)
    const request = await prepare(input)
    check(request?.operation === input.operation)
    const payload = JSON.stringify(request)
    const accounts = (await visible(origin)).filter(c => input.account === undefined || c.account === input.account)
    check(accounts.length === 1, '請指定一個已連線的帳號。')
    const c = accounts[0]
    ws.verify(origin)
    const args = [origin.taskId, origin.projectId, input.key]
    const fingerprint = digest([c.account, request])
    const row = store().prepare('SELECT * FROM service_requests WHERE task=? AND project=? AND nonce=?').get(...args)
    if (row) {
      check(row.fingerprint === fingerprint, '這個識別碼已用於其他操作。')
      return result(row)
    }
    const read = reads.has(request.operation)
    if (!read) check(store().prepare("SELECT COUNT(*) AS n FROM service_requests WHERE task=? AND state='pending'").get(origin.taskId).n < 20)
    const requestId = randomUUID()
    store().prepare("INSERT INTO service_requests VALUES (?,?,?,?,?,?,?,?,?,?,'pending',NULL,?)")
      .run(requestId, ...args, JSON.stringify(origin), payload, fingerprint, c.account, label(c), binding(c), Date.now())
    if (!read) return { id: requestId, state: 'pending' }
    // Claim synchronously before yielding. Use the same statements as manual review
    // so cloud stores can enforce the existing SQL allowlist.
    check(store().prepare("UPDATE service_requests SET state='sending' WHERE id=? AND state='pending'").run(requestId).changes === 1)
    return perform(requestId, origin, c, JSON.parse(payload), binding(c), label(c))
  })
  register('agent.result', ({ id }) => {
    const origin = current()
    const row = store().prepare('SELECT * FROM service_requests WHERE id=? AND task=? AND project=?').get(id, origin.taskId, origin.projectId)
    check(row)
    return result(row)
  })
  async function perform(id, origin, account, request, expectedBinding, expectedLabel) {
    let state = 'uncertain', output = null
    try {
      const response = await execute(account, request, async () => {
        check((await visible(origin)).some(c => binding(c) === expectedBinding && label(c) === expectedLabel))
        ws.verify(origin)
      })
      const text = JSON.stringify(response ?? null)
      output = text.length <= 512000 ? text : JSON.stringify({ tooLarge: true })
      state = 'completed'
    } catch (error) {
      // Provider error text can contain request headers. Do not echo it to the task.
      if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
        state = 'refused'
        output = JSON.stringify({ status: error.status })
      }
    }
    store().prepare('UPDATE service_requests SET state=?, result=?, payload=NULL WHERE id=?').run(state, output, id)
    return result({ id, state, result: output })
  }
  async function resume(origin, id, state) {
    try { await ws.resume(origin, 'Service request ' + id + ' is ' + state + '. Read ' + context.id + '.agent.result with this id. Do not repeat the request.') }
    catch { /* A closed conversation need not be reopened. The originating task can still poll. */ }
  }
  // Drain pre-upgrade reads serially without blocking inbox refresh or racing a manual decision.
  let draining = false
  async function drain(rows) {
    draining = true
    try {
      for (const row of rows) {
        if (closed) return
        const origin = JSON.parse(row.origin)
        const request = JSON.parse(row.payload)
        if (!store().prepare("UPDATE service_requests SET state='sending' WHERE id=? AND state='pending'").run(row.id).changes) continue
        let state
        try {
          const accounts = (await visible(origin)).filter(c => binding(c) === row.binding && label(c) === row.label)
          check(accounts.length === 1 && digest([accounts[0].account, request]) === row.fingerprint)
          ws.verify(origin)
          state = (await perform(row.id, origin, accounts[0], request, row.binding, row.label)).state
        } catch {
          if (closed) return
          state = 'refused'
          store().prepare('UPDATE service_requests SET state=?, result=?, payload=NULL WHERE id=?').run(state, null, row.id)
        }
        await resume(origin, row.id, state)
      }
    } finally { draining = false }
  }
  register('requests', () => {
    check(ws.fromOwnView(), '請從訊息匣操作。')
    if (!ws.openStore) return []
    const pending = store().prepare("SELECT * FROM service_requests WHERE state='pending' ORDER BY created").all()
    const legacy = pending.filter(row => reads.has(JSON.parse(row.payload).operation))
    if (!draining && legacy.length) void drain(legacy).catch(() => { /* Retry unclaimed rows on the next refresh. */ })
    return pending.filter(row => !reads.has(JSON.parse(row.payload).operation)).map(row => {
      const { project, task } = JSON.parse(row.origin)
      return { id: row.id, project, projectId: row.project, task, taskId: row.task, createdAt: row.created, account: row.label, request: JSON.parse(row.payload) }
    })
  })
  register('review', async input => {
    const { id, approve } = input
    check(Object.keys(input).every(key => ['id', 'approve'].includes(key)))
    check(ws.fromOwnView() && typeof approve === 'boolean', '請從訊息匣操作。')
    const row = store().prepare("SELECT * FROM service_requests WHERE id=? AND state='pending'").get(id)
    check(row, '這個操作已處理或已過期。')
    const origin = JSON.parse(row.origin)
    let state = 'rejected'
    if (approve) {
      const accounts = (await visible(origin)).filter(c => binding(c) === row.binding && label(c) === row.label)
      check(accounts.length === 1, '帳號或授權已改變，請重新提出要求。')
      ws.verify(origin)
      check(store().prepare("UPDATE service_requests SET state='sending' WHERE id=? AND state='pending'").run(id).changes === 1)
      state = (await perform(id, origin, accounts[0], JSON.parse(row.payload), row.binding, row.label)).state
    } else {
      check(store().prepare("UPDATE service_requests SET state='rejected', payload=NULL WHERE id=? AND state='pending'").run(id).changes === 1)
    }
    await resume(origin, id, state)
    return { id, state }
  })
  return () => { closed = true; db?.close() }
}

// A workspace may use a global grant, a project grant, or a stricter provider rule.
// An empty configuration allows a freshly connected global account to receive proposals.
exports.allowed = (ws, origin, credential, projects = []) => {
  const item = ws.credentials?.describe(credential)
  if (!item?.available || (item.scope !== 'global' && item.projectId !== origin.projectId)) return false
  const ids = projects.filter(Boolean)
  return !ids.length || ids.includes(origin.projectId)
}

const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const invalid = () => { throw new Error('Invalid service operation') }

/** Fixed service origin and routes. Headers, token, path templates and verbs come only from the package. */
exports.service = function service(context, { base, headers, routes, connections, authorize, checkResponse, encode, readPosts }) {
  const controller = new AbortController()
  const descriptors = new Map(Object.entries(routes).map(([operation, route]) => {
    const [method, template] = route.split(' ')
    const path = Array.from(template.matchAll(/{(\w+)}/g), match => match[1])
    return [operation, { operation, method, template, path, body: !['GET', 'DELETE'].includes(method) }]
  }))
  const operations = [...descriptors.values()].map(value => encode
    ? { ...value, variables: encode(value.operation, {}).query.match(/\$\w+:\s*[\w!]+/g) || [] }
    : value)
  function prepare({ operation, path = {}, query = {}, body }) {
    const descriptor = descriptors.get(operation)
    if (!descriptor || !record(path) || !record(query) || Object.keys(path).length !== descriptor.path.length) invalid()
    for (const key of descriptor.path)
      if (!Object.hasOwn(path, key) || typeof path[key] !== 'string' || !/^[a-zA-Z0-9_.@-]{1,256}$/.test(path[key]) || /^\.{1,2}$/.test(path[key])) invalid()
    for (const [key, value] of Object.entries(query)) {
      if (!/^[a-zA-Z][\w.-]*$/.test(key) || /token|authoriz|api.?key|secret|method/i.test(key) ||
          !['string', 'boolean', 'number'].includes(typeof value)) invalid()
    }
    if (encode && Object.keys(query).length) invalid()
    if (body !== undefined && (!descriptor.body || !record(body))) invalid()
    if (body && Object.keys(body).some(key => /^(?:_method|token|access_token|refresh_token|authorization)$/i.test(key))) invalid()
    return { operation, path, query, ...(body ? { body } : {}) }
  }
  async function execute(connection, request, verify) {
    const { operation, path, query, body } = prepare(request)
    const { method, template } = descriptors.get(operation)
    const url = new URL(base + template.replace(/{(\w+)}/g, (_, key) => encodeURIComponent(path[key])))
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
    const authorization = await authorize(connection)
    await verify()
    if (!authorization || controller.signal.aborted) invalid()
    const init = {
      method, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      headers: { ...headers, authorization },
    }
    if (body !== undefined || encode) {
      init.headers['content-type'] = 'application/json'
      init.body = JSON.stringify(encode ? encode(operation, body ?? {}) : body)
    }
    const response = await fetch(url, init)
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error('Provider refused request'), { status: response.status })
    }
    if (response.status === 204) return { ok: true }
    const raw = await response.text()
    // Do not pass a credential back even if an upstream server echoes our headers.
    if (raw.includes(authorization.replace(/^Bearer /, ''))) invalid()
    const result = raw ? JSON.parse(raw) : { ok: true }
    checkResponse?.(result)
    return result
  }
  const stop = exports.register(context, { connections, operations, prepare, execute, readPosts })
  return () => { controller.abort(); stop() }
}
