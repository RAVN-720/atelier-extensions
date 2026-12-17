'use strict'

const { createTriage, valid } = require('./triage.cjs')
const { identify, createSlack, SlackError } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')
const { createDirectMessages } = require('./dm.cjs')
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
    dmConnection = {},
    dm,
    mentions,
    transport,
    lastError = null,
    dmError = null,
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
  const dmOwner = (account) => account.teamId + ':' + account.userId
  function startDM() {
    dm?.stop()
    dm = null
    const route = routes().find((r) => r.channel === 'dm' && r.enabled)
    if (!closed && route) {
      if (!dmConnection.teamId || route.dmOwner !== dmOwner(dmConnection)) {
        dmError = '請重新連接原私訊工作區和帳號。'
        return
      }
      dm = createDirectMessages({
        ...dmConnection,
        db,
        intake,
        queue,
        projectId: route.projectId,
        since: route.autoSince,
      })
      dm.start()
    }
  }
  function start() {
    mentions?.stop()
    mentions = null
    transport?.stop()
    transport = null
    const direct = routes().find((r) => r.channel === '*' && r.enabled)
    const enabled = routes().filter((r) => r.enabled && r.channel !== '*' && r.channel !== 'dm')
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
  const ready = Promise.all([
    ws.secrets
      .read('connection')
      .then((value) => {
        if (closed) return
        connection = value || {}
        start()
      })
      .catch(() => {
        lastError = '無法讀取連線，請檢查主機的加密設定。'
      }),
    ws.secrets
      .read('dm-connection')
      .then((value) => {
        if (closed) return
        dmConnection = value || {}
      })
      .catch(() => {
        dmError = '無法讀取私訊連線，請檢查主機的加密設定。'
      }),
  ]).then(() => {
    try {
      if (!closed && !dmError) startDM()
    } catch {
      dmError = '無法啟動私訊同步，請檢查帳號和設定。'
    }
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
    dm?.stop()
    mentions?.stop()
    mentions = null
    transport?.stop()
    const finish = () => {
      if (queue.busy() || dm?.busy() || configuring) setTimeout(finish, 250).unref()
      else db.close()
    }
    finish()
  })
  const visible = () => {
    const { teamId, userId, url, appToken, linearToken } = connection
    return teamId ? { teamId, userId, url, hasApp: !!appToken, hasLinear: !!linearToken } : {}
  }
  async function connect(input) {
    if (Object.hasOwn(input, 'dmUserToken')) {
      const userToken = input.dmUserToken
      valid(!input.userToken && !input.linearToken && !input.appToken)
      valid(
        typeof userToken === 'string' &&
          userToken.length > 0 &&
          userToken.length < 4096 &&
          !/\s/.test(userToken),
      )
      const account = await identify(userToken, globalThis.fetch, ['search:read', 'im:history']).catch((e) => {
        if (e instanceof SlackError && e.message === 'missing_scope')
          valid(false, '私訊需要 search:read 和 im:history，請重新授權。')
        throw e
      })
      const owner = routes().find((r) => r.channel === 'dm')?.dmOwner
      valid(!owner || owner === dmOwner(account), '請使用原私訊工作區和帳號。')
      valid(
        !dmConnection.teamId ||
          (dmConnection.teamId === account.teamId && dmConnection.userId === account.userId),
        '請使用原私訊工作區和帳號。',
      )
      const value = { ...account, userToken }
      await ws.secrets.write('dm-connection', value)
      dmConnection = value
      dmError = null
      startDM()
      return
    }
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
      (channel === 'dm' ? dmConnection.teamId || !enabled : connection.teamId) &&
        typeof channel === 'string' &&
        (channel === 'dm' || channel === '*' || /^[CG][A-Z0-9]{5,24}$/.test(channel)),
    )
    valid(
      Number.isInteger(days) &&
        days >= 1 &&
        days <= 365 &&
        typeof auto === 'boolean' &&
        typeof enabled === 'boolean',
    )
    valid(
      typeof rules === 'string' && rules.length <= 4096 && (!teamKey || /^[A-Z][A-Z0-9]{0,12}$/.test(teamKey)),
    )
    valid(!owner || (teamKey && /^[a-f0-9-]{36}$/.test(owner)))
    if (channel === 'dm') valid(!workflowId && !teamKey && !owner && !rules && auto && days === 1)
    if (channel === '*') valid(!teamKey && !owner && !rules && auto)
    const others = routes(),
      old = others.find((r) => r.channel === channel)
    if (channel === 'dm') valid(enabled || old)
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
      ...(channel === 'dm' ? { dmOwner: old?.dmOwner || dmOwner(dmConnection) } : {}),
      since: old?.since ?? time - days * 86400000,
      autoSince: (channel === '*' || channel === 'dm') && old?.enabled && enabled ? old.autoSince : time,
    }
    valid(!closed)
    if (enabled) intake.authorize(projectId, true)
    db.prepare('INSERT OR REPLACE INTO routes VALUES(?,?)').run(channel, JSON.stringify(value))
    if (!enabled && !others.some((r) => r.channel !== channel && r.projectId === projectId && r.enabled))
      intake.authorize(projectId, false)
    if (channel === 'dm') startDM()
    else start()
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
    const items = queue.list(taskId)
    const { teamId, userId, url } = dmConnection
    if (teamId && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dm_drafts'").get()) {
      const rows = db
        .prepare('SELECT data FROM dm_drafts WHERE owner=? AND (? IS NULL OR task=?)')
        .all(teamId + ':' + userId, taskId ?? null, taskId ?? null)
      items.push(...rows.map((r) => JSON.parse(r.data)))
      items.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    if (taskId) return { projects: [], routes: [], connection: {}, dmConnection: {}, sync: {}, items }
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
        search.gap || !sync.connected
          ? '跨頻道搜尋受 Slack 索引及搜尋篩選限制，部分標註可能延遲或遺漏。'
          : false
    }
    if (dm) {
      const info = dm.status()
      if (info.error === 'missing_scope') info.error = '私訊需要 search:read 和 im:history，請重新授權。'
      else if (info.error) info.error = '私訊同步失敗（' + info.error + '）'
      if (!transport) Object.assign(sync, info, { connected: false })
      sync.dm = info
      sync.error ||= info.error
      sync.gap ||= info.gap
    }
    return {
      projects: intake.projects(),
      dmConnection: teamId ? { teamId, userId, url } : {},
      routes: routes().map(({ since, autoSince, dmOwner, ...r }) => r),
      connection: visible(),
      sync: { ...sync, error: dmError || lastError || sync.error },
      items,
    }
  })
  for (const [name, fn] of Object.entries({ connect, route })) {
    command(name, async (input) => {
      valid(!configuring && !queue.busy() && !dm?.busy(), '正在核對工作，請稍後重試。')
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
    valid(transport || (!channel && dm), '請先連接 Slack 並啟用頻道。')
    if (channel) await transport.syncThread(channel, threadTs)
    else await Promise.all([transport?.poll(), mentions?.poll(), dm?.poll()])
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
