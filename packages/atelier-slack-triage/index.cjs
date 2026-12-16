'use strict'

const { createTriage, valid } = require('./triage.cjs')
const { identify, createSlack } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')
const { linear } = require('./linear.cjs')

exports.activate = (context) => {
  const ws = context.workspace,
    intake = ws.intake
  const db = ws.openStore()
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL)',
  )
  const routes = () =>
    db
      .prepare('SELECT data FROM routes ORDER BY channel')
      .all()
      .map((r) => JSON.parse(r.data))
  let closed = false,
    connection = {},
    mentions,
    transport,
    lastError = null,
    configuring = false
  const alive = () => !closed
  const queue = createTriage({
    db,
    intake,
    tracker: () => linear(connection.linearToken),
    routes,
    identity: () => connection,
    alive,
  })
  function start() {
    mentions?.stop()
    mentions = null
    transport?.stop()
    transport = null
    const direct = routes().find((r) => r.channel === '*' && r.enabled)
    const enabled = routes().filter((r) => r.enabled && r.channel !== '*')
    if (direct && connection.teamId && !closed) {
      mentions = createMentions({
        ...connection,
        db,
        since: direct.autoSince,
        onMessage: (m) => {
          if (!closed) queue.ingest(m)
        },
      })
      mentions.start()
    }
    if ((!enabled.length && !direct) || !connection.teamId || closed) return
    transport = createSlack({
      ...connection,
      db,
      mentions: !!direct,
      channels: enabled.map((r) => r.channel),
      daysByChannel: Object.fromEntries(enabled.map((r) => [r.channel, r.days])),
      onMessage: (m) => queue.ingest(m, m.manual),
    })
    transport.start()
  }
  const ready = ws.secrets
    .read('connection')
    .then((value) => {
      if (closed) return
      connection = value || {}
      start()
    })
    .catch(() => {
      lastError = '無法讀取連線，請檢查主機的加密設定。'
    })
  function pump() {
    if (closed || configuring || !connection.teamId) return
    void queue.tick().catch(() => {
      lastError = '無法更新回報，請檢查工作區。'
    })
  }
  const timer = setInterval(pump, 5000)
  timer.unref()
  context.onDispose(() => {
    closed = true
    clearInterval(timer)
    mentions?.stop()
    mentions = null
    transport?.stop()
    const finish = () => {
      if (queue.busy() || configuring) setTimeout(finish, 250).unref()
      else db.close()
    }
    finish()
  })
  const visible = () => {
    const { teamId, userId, url, appToken, linearToken } = connection
    return teamId ? { teamId, userId, url, hasApp: !!appToken, hasLinear: !!linearToken } : {}
  }
  async function connect(input) {
    const userToken = input.userToken || connection.userToken
    const appToken = input.appToken || connection.appToken
    const linearToken = input.linearToken || connection.linearToken
    for (const t of [userToken, appToken, linearToken])
      valid(!t || (typeof t === 'string' && t.length < 4096 && !/\s/.test(t)))
    valid(userToken, '請提供 Slack 使用者權杖。')
    const account = await identify(userToken)
    valid(
      !connection.teamId || (connection.teamId === account.teamId && connection.userId === account.userId),
      '請使用原 Slack 工作區和帳號。',
    )
    const who = linearToken ? await linear(linearToken).identity() : null
    valid(
      !connection.who || (connection.who.org === who?.org && connection.who.id === who.id),
      '請使用原 Linear 帳號。',
    )
    const value = { ...account, userToken, appToken, linearToken, who }
    await ws.secrets.write('connection', value)
    connection = value
    lastError = null
    start()
  }
  async function route(input) {
    const { channel, projectId, days, enabled, auto } = input
    const workflowId = input.workflowId || '',
      teamKey = (input.teamKey || '').trim().toUpperCase()
    const owner = input.owner || '',
      rules = input.rules || ''
    valid(
      connection.teamId &&
        typeof channel === 'string' &&
        (channel === '*' || /^[CG][A-Z0-9]{5,24}$/.test(channel)),
    )
    valid(
      Number.isInteger(days) &&
        days >= 1 &&
        days <= 365 &&
        typeof auto === 'boolean' &&
        typeof enabled === 'boolean',
    )
    valid(typeof rules === 'string' && rules.length <= 4096 && (!teamKey || /^[A-Z][A-Z0-9]{0,12}$/.test(teamKey)))
    valid(!owner || (teamKey && /^[a-f0-9-]{36}$/.test(owner)))
    if (channel === '*') valid(!teamKey && !owner && !rules && auto)
    const others = routes(),
      old = others.find((r) => r.channel === channel)
    valid(!old || old.projectId === projectId, '這個頻道已有專案紀錄，請保留原專案。')
    const project = intake.projects().find((p) => p.id === projectId)
    if (enabled) {
      valid(project && (!workflowId || project.workflows.some((w) => w.id === workflowId)))
      if (teamKey) {
        valid(connection.linearToken, '請先連接 Linear。')
        await linear(connection.linearToken).teamInfo(teamKey, owner)
      }
    }
    const time = Date.now()
    const value = {
      channel,
      projectId,
      workflowId,
      teamKey,
      owner,
      rules,
      days,
      auto,
      enabled,
      since: old?.since ?? time - days * 86400000,
      autoSince: channel === '*' && old?.enabled && enabled ? old.autoSince : time,
    }
    valid(!closed)
    if (enabled) intake.authorize(projectId, true)
    db.prepare('INSERT OR REPLACE INTO routes VALUES(?,?)').run(channel, JSON.stringify(value))
    if (!enabled && !others.some((r) => r.channel !== channel && r.projectId === projectId && r.enabled))
      intake.authorize(projectId, false)
    start()
  }
  function command(name, run) {
    context.commands.register(context.id + '.' + name, async (input = {}) => {
      try {
        valid(ws.fromOwnView(), '請從 Slack 回饋畫面操作。')
        await ready
        valid(!closed)
        return await run(input)
      } catch (e) {
        const message =
          typeof e?.message === 'string' && /^[\p{Script=Han}]/u.test(e.message) && e.message.length < 128
            ? e.message
            : '無法處理，請確認連線、工作區權限與設定。'
        throw new context.commands.ValidationError(message)
      }
    })
  }
  command('list', ({ taskId }) => {
    if (taskId) return { projects: [], routes: [], connection: {}, sync: {}, items: queue.list(taskId) }
    const sync = transport?.status() || {
      connected: false,
      lastSync: null,
      error: null,
      gap: false,
      retryAt: null,
    }
    const search = mentions?.status()
    if (search) {
      sync.lastSync = search.lastSync
      sync.retryAt = search.retryAt || sync.retryAt
      sync.error =
        search.error === 'missing_scope'
          ? '請替 Slack 使用者權杖增加 search:read 並重新授權。'
          : search.error || sync.error
      sync.gap =
        search.gap || !sync.connected ? '跨頻道搜尋受 Slack 索引及搜尋篩選限制，部分標註可能延遲或遺漏。' : false
    }
    return {
      projects: intake.projects(),
      routes: routes().map(({ since, autoSince, ...r }) => r),
      connection: visible(),
      sync: { ...sync, error: lastError || sync.error },
      items: queue.list(),
    }
  })
  for (const [name, fn] of Object.entries({ connect, route })) {
    command(name, async (input) => {
      valid(!configuring && !queue.busy(), '正在核對工作，請稍後重試。')
      configuring = true
      try {
        await fn(input)
        return { ok: true }
      } finally {
        configuring = false
      }
    })
  }
  command('sync', async ({ channel, threadTs }) => {
    valid(transport, '請先連接 Slack 並啟用頻道。')
    if (channel) await transport.syncThread(channel, threadTs)
    else await Promise.all([transport.poll(), mentions?.poll()])
    pump()
    return { ok: true }
  })
  command('decide', async (input) => {
    valid(!configuring)
    await queue.decide(input)
    pump()
    return { ok: true }
  })
}
