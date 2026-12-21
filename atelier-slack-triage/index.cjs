'use strict'

const { createNotifications } = require('./notifications.cjs')
const { createTriage, valid } = require('./triage.cjs')
const { identify, createSlack, SlackError, api } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')
const { createGroupMentions } = require('./groups.cjs')
const { createDirectMessages } = require('./dm.cjs')
const { linear } = require('./linear.cjs')

// The extension host exposes a single workspace SQLite store. Secondary SQL
// uses separate tables and indexes; only constant SQL, never values, is rewritten.
const names =
  /\b(?:routes|slot_guard|cases|events|by_thread|by_message|by_root|slack_(?:subscriptions|notifications|read_cursors|read_due|read_limits|envelopes|envelope_age|mention_sync|mention_seen)|dm_(?:sync|heads|drafts))\b/g
function secondaryStore(db) {
  const scope = (sql) => sql.replace(names, 'secondary_$&')
  return { exec: (sql) => db.exec(scope(sql)), prepare: (sql) => db.prepare(scope(sql)) }
}
function descriptor({ teamId, userId, url }) {
  valid(
    /^T[A-Z0-9]+$/.test(teamId) &&
      /^[UW][A-Z0-9]+$/.test(userId) &&
      /^https:\/\/[a-z0-9-]+\.slack\.com\/?$/i.test(url),
    '請重新確認 Slack 身分。',
  )
  return { teamId, userId, host: new URL(url).hostname }
}
const same = (a, b) => a.teamId === b.teamId && a.userId === b.userId && a.host === b.host
const overlaps = (a, b) => a.teamId === b.teamId || a.host === b.host
const disabled = '工作區或專案綁定衝突，已停止同步。請核對原設定。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  let closed = false,
    configuring = false
  const primary = createSlot(ws, db, '', () => secondary)
  const secondary = createSlot(ws, secondaryStore(db), 'secondary-', () => primary)
  const slots = [primary, secondary]
  const ready = Promise.all(slots.map((s) => s.load())).then(() => {
    if (closed) return
    for (const slot of slots) slot.inspect()
    if (slots.some((s) => s.unknown())) {
      for (const slot of slots) slot.block()
    }
    for (const slot of slots) slot.start()
  })
  context.onDispose(() => {
    closed = true
    for (const slot of slots) slot.stop()
    const finish = () => {
      if (configuring || slots.some((s) => s.busy())) setTimeout(finish, 250).unref()
      else db.close()
    }
    finish()
  })
  for (const name of ['list', 'connect', 'route', 'sync', 'decide']) {
    context.commands.register(context.id + '.' + name, async (input = {}) => {
      try {
        valid(ws.fromOwnView(), '請從 Slack 回饋畫面操作。')
        await ready
        valid(!closed)
        const { slot = 'primary', taskId } = input
        valid(slot === 'primary' || slot === 'secondary')
        if (name === 'list') {
          valid(taskId === undefined || (typeof taskId === 'string' && !!taskId.trim()))
          const a = primary.list(input),
            b = secondary.list(input)
          if (taskId) a.items.push(...b.items)
          return { ...a, secondary: b }
        }
        const selected = slot === 'primary' ? primary : secondary
        valid(!selected.blocked(), disabled)
        valid(!configuring, '正在核對工作，請稍後重試。')
        if (name === 'sync' || name === 'decide') return await selected[name](input)
        valid(!selected.busy(), '正在核對工作，請稍後重試。')
        configuring = true
        try {
          await selected[name](input)
          return { ok: true }
        } finally {
          configuring = false
        }
      } catch (e) {
        const message =
          typeof e?.message === 'string' && /^[\p{Script=Han}]/u.test(e.message) && e.message.length < 128
            ? e.message
            : '無法處理，請確認連線、工作區權限與設定。'
        throw new context.commands.ValidationError(message)
      }
    })
  }
}

async function verifyApp(appToken, account) {
  if (!appToken) return
  const result = await api(globalThis.fetch, appToken, 'auth.test', {}, new AbortController().signal).catch(
    () => valid(false, '無法驗證 Socket Mode 所屬的工作區，請使用已驗證的權杖或定時同步。'),
  )
  valid(
    result.team_id === account.teamId &&
      typeof result.url === 'string' &&
      new URL(result.url).origin === new URL(account.url).origin,
    'Socket Mode 必須與 Slack 使用者位於相同工作區。',
  )
}

function createSlot(ws, db, prefix, other) {
  const intake = ws.intake
  db.exec(`CREATE TABLE IF NOT EXISTS routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL)`)
  let pin,
    blocked = false,
    unknown = false,
    verified = false
  const stored = () =>
    db
      .prepare('SELECT data FROM routes ORDER BY channel')
      .all()
      .map((r) => JSON.parse(r.data))
  // Old routes without a validated binding stay visible and paused. A person
  // must explicitly enable them, which starts a fresh collection window.
  const routes = () => stored().map((r) => (r.binding ? r : { ...r, enabled: false }))
  const projects = () => new Set(stored().map((r) => r.projectId))
  const pinnedProject = () => stored().find((r) => r.channel === '*' || r.channel === 'dm')?.projectId
  const accounts = () =>
    [pin, ...[connection, dmConnection].filter((a) => a.teamId).map(descriptor)].filter(Boolean)
  function reserve(account) {
    const owner = descriptor(account)
    valid(
      accounts().every((a) => same(a, owner)),
      '請使用此工作區原本的 Slack 帳號。',
    )
    valid(
      !other()
        .accounts()
        .some((a) => overlaps(a, owner)),
      '另一個工作區已使用相同的 Slack 團隊或網域。',
    )
    if (!pin) {
      db.prepare('INSERT INTO slot_guard VALUES(1,?)').run(JSON.stringify(owner))
      pin = owner
    }
  }
  function inspect() {
    if (unknown) return
    try {
      const all = accounts()
      const rows = stored()
      const destinations = other().projects()
      const peers = other().accounts()
      for (const owner of all)
        valid(all.every((a) => same(a, owner)) && !peers.some((a) => overlaps(a, owner)))
      for (const row of rows) {
        const cred = row.channel === 'dm' ? dmConnection : connection
        valid(cred.teamId && !destinations.has(row.projectId))
        if (row.channel === 'dm' || row.channel === '*') valid(row.projectId === pinnedProject())
        if (row.dmOwner) valid(row.dmOwner === dmOwner(cred))
        if (row.binding) valid(pin && same(pin, row.binding) && row.binding.projectId === row.projectId)
      }
      // Validate retained source records, including an interrupted legacy
      // setup where a connection or route may have disappeared.
      const identity = all[0]
      for (const event of db
        .prepare("SELECT DISTINCT substr(mid,1,instr(mid,':')-1) AS team FROM events")
        .all())
        valid(event.team === identity?.teamId)
      const allowed = new Set(rows.map((r) => r.projectId))
      for (const record of queue.list())
        valid(allowed.has(record.projectId) && new URL(record.url).hostname === identity?.host)
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dm_drafts'").get()) {
        for (const row of db.prepare('SELECT owner,data FROM dm_drafts').all()) {
          const item = JSON.parse(row.data)
          valid(
            row.owner === dmOwner(dmConnection) &&
              allowed.has(item.projectId) &&
              new URL(item.url).hostname === identity?.host,
          )
        }
      }
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slack_notifications'").get()) {
        for (const row of db.prepare('SELECT owner,project,data FROM slack_notifications').all()) {
          const item = JSON.parse(row.data)
          valid(
            identity &&
              row.owner === dmOwner(identity) &&
              allowed.has(row.project) &&
              item.projectId === row.project &&
              new URL(item.url).hostname === identity.host,
          )
        }
      }
      if (all.length && !pin) reserve(connection.teamId ? connection : dmConnection)
    } catch {
      blocked = true
    }
  }
  function verify(account) {
    return async (socket = false) => {
      if (account === connection && !socket) verified = false
      const current = await identify(account.userToken)
      if (!pin || !same(pin, descriptor(current))) {
        blocked = true
        stopReaders()
        throw new SlackError('invalid_identity')
      }
      if (socket) await verifyApp(account.appToken, current)
      if (account === connection) verified = true
    }
  }
  let closed = false,
    connection = {},
    dmConnection = {},
    dm,
    mentions,
    participation,
    groups,
    transport,
    lastError = null,
    dmError = null,
    configuring = false
  const alive = () => !closed && !blocked
  const queue = createTriage({
    db,
    intake,
    tracker: () => linear(connection.linearToken),
    routes,
    identity: () => connection,
    alive,
  })
  const dmOwner = (account) => account.teamId + ':' + account.userId
  function notifications(account, setting) {
    if (!setting?.unified) return
    valid(typeof intake.route === 'function', '請先更新 Atelier 以使用統一通知。')
    const previous = db.prepare('SELECT payload FROM cases WHERE root=? ORDER BY updated DESC')
    return createNotifications({
      db,
      intake,
      ...account,
      groups: () => groups?.ids() || [],
      route: () => alive() && routes().find((r) => r.channel === setting.channel && r.unified),
      legacy: (project, root) =>
        previous
          .all(root)
          .map((x) => JSON.parse(x.payload))
          .find(
            (x) =>
              x.projectId === project &&
              x.taskId &&
              x.state === 'linked' &&
              ['done', 'in_progress'].includes(
                intake.status({ projectId: project, taskId: x.taskId }).status,
              ),
          )?.taskId,
    })
  }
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
        notifications: notifications(dmConnection, route),
        verify: verify(dmConnection),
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
    participation?.stop()
    participation = null
    groups?.stop()
    groups = null
    mentions?.stop()
    mentions = null
    transport?.stop()
    transport = null
    const direct = routes().find((r) => r.channel === '*' && r.enabled)
    const enabled = routes().filter((r) => r.enabled && r.channel !== '*' && r.channel !== 'dm')
    const notify = notifications(connection, direct)
    // Discover recent thread roots without submitting historical messages.
    const discoverSince = notify ? Math.max(0, direct.autoSince - direct.days * 86400000) : direct?.autoSince
    if (direct && connection.teamId && !closed) {
      if (notify) {
        participation = createMentions({
          ...connection,
          db,
          verify: verify(connection),
          since: discoverSince,
          participation: true,
          onMessage: (m) => {
            if (!closed && !m.channel.startsWith('D')) return notify.deliver(m)
          },
        })
        participation.start()
        if (direct.groups) {
          groups = createGroupMentions({
            ...connection,
            db,
            verify: verify(connection),
            since: direct.groupsSince,
            onMessage: (m) => {
              if (!closed) return notify.deliver(m)
            },
          })
          groups.start()
        }
      }
      mentions = createMentions({
        ...connection,
        verify: verify(connection),
        db,
        since: discoverSince,
        onMessage: (m) => {
          if (!closed) return notify ? notify.deliver(m) : queue.ingest(m)
        },
      })
      mentions.start()
    }
    if ((!enabled.length && !direct) || !connection.teamId || closed) return
    transport = createSlack({
      ...connection,
      verify: verify(connection),
      db,
      mentions: !!direct,
      channels: enabled.map((r) => r.channel),
      daysByChannel: Object.fromEntries(enabled.map((r) => [r.channel, r.days])),
      subscriptions: notify?.threads,
      since: direct?.autoSince,
      onMessage: async (m) => {
        if (notify && (await notify.deliver(m))) return
        if (enabled.some((r) => r.channel === m.channel) || !notify) queue.ingest(m, m.manual)
      },
    })
    transport.start()
  }
  async function load() {
    try {
      const saved = db.prepare('SELECT data FROM slot_guard WHERE id=1').get()
      if (saved) pin = JSON.parse(saved.data)
      connection = (await ws.secrets.read(prefix + 'connection')) || {}
      dmConnection = (await ws.secrets.read(prefix + 'dm-connection')) || {}
      accounts()
      stored()
    } catch {
      unknown = blocked = true
    }
  }
  function begin() {
    if (blocked || closed) return
    try {
      start()
      startDM()
    } catch {
      blocked = true
      stopReaders()
    }
  }
  function pump() {
    if (closed || blocked || !verified || configuring || !connection.teamId) return
    void queue.tick().catch(() => {
      lastError = '無法更新回報，請檢查工作區。'
    })
  }
  const timer = setInterval(pump, 5000)
  timer.unref()
  function stopReaders() {
    dm?.stop()
    participation?.stop()
    participation = null
    groups?.stop()
    groups = null
    mentions?.stop()
    transport?.stop()
  }
  function stop() {
    closed = true
    clearInterval(timer)
    stopReaders()
  }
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
      const account = await identify(userToken, globalThis.fetch, ['search:read', 'im:history']).catch(
        (e) => {
          if (e instanceof SlackError && e.message === 'missing_scope')
            valid(false, '私訊需要 search:read 和 im:history，請重新授權。')
          throw e
        },
      )
      const owner = routes().find((r) => r.channel === 'dm')?.dmOwner
      valid(!owner || owner === dmOwner(account), '請使用原私訊工作區和帳號。')
      valid(
        !dmConnection.teamId ||
          (dmConnection.teamId === account.teamId && dmConnection.userId === account.userId),
        '請使用原私訊工作區和帳號。',
      )
      const value = { ...account, userToken }
      valid(alive())
      reserve(account)
      await ws.secrets.write(prefix + 'dm-connection', value)
      dmConnection = value
      dmError = null
      startDM()
      return
    }
    const userToken = input.userToken || connection.userToken
    const appToken = input.appToken === null ? undefined : input.appToken || connection.appToken
    const linearToken = input.linearToken || connection.linearToken
    for (const t of [userToken, appToken, linearToken])
      valid(!t || (typeof t === 'string' && t.length < 4096 && !/\s/.test(t)))
    valid(userToken, '請提供 Slack 使用者權杖。')
    const account = await identify(userToken)
    valid(
      !connection.teamId || (connection.teamId === account.teamId && connection.userId === account.userId),
      '請使用原 Slack 工作區和帳號。',
    )
    await verifyApp(appToken, account)
    const who = linearToken ? await linear(linearToken).identity() : null
    valid(
      !connection.who || (connection.who.org === who?.org && connection.who.id === who.id),
      '請使用原 Linear 帳號。',
    )
    const value = { ...account, userToken, appToken, linearToken, who }
    valid(alive())
    reserve(account)
    await ws.secrets.write(prefix + 'connection', value)
    verified = true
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
      typeof rules === 'string' &&
        rules.length <= 4096 &&
        (!teamKey || /^[A-Z][A-Z0-9]{0,12}$/.test(teamKey)),
    )
    valid(!owner || (teamKey && /^[a-f0-9-]{36}$/.test(owner)))
    if (channel === 'dm') valid(!workflowId && !teamKey && !owner && !rules && auto && days === 1)
    if (channel === '*') valid(!teamKey && !owner && !rules && auto)
    const others = routes(),
      old = others.find((r) => r.channel === channel)
    if (channel === 'dm') valid(enabled || old)
    valid(!old || old.projectId === projectId, '這個頻道已有專案紀錄，請保留原專案。')
    valid(!other().projects().has(projectId), '此專案已綁定其他 Slack 工作區。')
    if (channel === 'dm' || channel === '*')
      valid(!pinnedProject() || pinnedProject() === projectId, '直接標註和一對一私訊必須使用同一個專案。')
    if (enabled) await verify(channel === 'dm' ? dmConnection : connection)()
    const project = intake.projects().find((p) => p.id === projectId)
    if (enabled) {
      valid(project && (!workflowId || project.workflows.some((w) => w.id === workflowId)))
      if (teamKey) {
        valid(connection.linearToken, '請先連接 Linear。')
        await linear(connection.linearToken).teamInfo(teamKey, owner)
      }
    }
    const time = Date.now()
    const unified = (channel === '*' || channel === 'dm') && input.unified === true
    if (enabled && unified) valid(typeof intake.route === 'function', '請先更新 Atelier 以使用統一通知。')
    if (enabled && (channel === '*' || channel === 'dm'))
      valid(
        !others.some(
          (r) =>
            r.channel !== channel && ['*', 'dm'].includes(r.channel) && r.enabled && !!r.unified !== unified,
        ),
        '請先暫停另一項同步，再一起啟用統一通知。',
      )
    const tagsGroups = channel === '*' && unified && input.groups === true
    const value = {
      unified,
      ...(tagsGroups ? { groups: true, groupsSince: old?.enabled && enabled && old.groups ? old.groupsSince : time } : {}),
      channel,
      projectId,
      workflowId,
      teamKey,
      owner,
      rules,
      days,
      auto,
      enabled,
      binding: { ...pin, projectId },
      ...(channel === 'dm' ? { dmOwner: old?.dmOwner || dmOwner(dmConnection) } : {}),
      since: old?.since ?? time - days * 86400000,
      autoSince: (channel === '*' || channel === 'dm') && old?.enabled && enabled ? old.autoSince : time,
    }
    valid(alive() && pin)
    if (enabled) intake.authorize(projectId, true)
    db.prepare('INSERT OR REPLACE INTO routes VALUES(?,?)').run(channel, JSON.stringify(value))
    if (!enabled && !others.some((r) => r.channel !== channel && r.projectId === projectId && r.enabled))
      intake.authorize(projectId, false)
    if (channel === 'dm') startDM()
    else start()
  }
  function list({ taskId }) {
    if (blocked)
      return {
        projects: [],
        routes: [],
        connection: {},
        dmConnection: {},
        items: [],
        blocked: true,
        sync: { error: disabled },
      }
    const items = queue.list(taskId)
    if (
      pin &&
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slack_notifications'").get()
    ) {
      const records = db
        .prepare('SELECT data FROM slack_notifications WHERE owner=? AND (? IS NULL OR task=?)')
        .all(dmOwner(pin), taskId ?? null, taskId ?? null)
      items.push(...records.map((r) => JSON.parse(r.data)))
      items.sort((a, b) => b.updatedAt - a.updatedAt)
    }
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
    if (participation?.status().error) sync.error ||= participation.status().error
    const grouped = groups?.status().error
    if (grouped)
      sync.error ||= grouped === 'missing_scope' ? '請替 Slack 使用者權杖增加 usergroups:read 並重新授權。' : grouped
    if (dm) {
      const info = dm.status()
      if (info.error === 'missing_scope') info.error = '私訊需要 search:read 和 im:history，請重新授權。'
      else if (info.error) info.error = '私訊同步失敗（' + info.error + '）'
      else if (info.history?.some(Boolean))
        info.error =
          '私訊搜尋已啟用，歷史同步未完整連線。請檢查 im:read、im:history、mpim:read 和 mpim:history。'
      if (!transport) Object.assign(sync, info, { connected: false })
      sync.dm = info
      sync.error ||= info.error
      sync.gap ||= info.gap
    }
    return {
      pinnedProjectId: pinnedProject(),
      projects: intake.projects().filter((p) => !other().projects().has(p.id)),
      dmConnection: teamId ? { teamId, userId, url } : {},
      routes: routes().map(({ since, autoSince, groupsSince, dmOwner, binding, ...r }) => r),
      connection: visible(),
      sync: {
        ...sync,
        error:
          dmError ||
          lastError ||
          sync.error ||
          (stored().some((r) => !r.binding && r.enabled) ? '舊版路由已暫停，請確認專案並重新啟用。' : null),
      },
      items,
    }
  }
  async function sync({ channel, threadTs }) {
    valid(transport || (!channel && dm), '請先連接 Slack 並啟用頻道。')
    if (channel) await transport.syncThread(channel, threadTs)
    else {
      await Promise.all([mentions?.poll(), participation?.poll(), groups?.poll(), dm?.poll()])
      await transport?.poll()
    }
    pump()
    return { ok: true }
  }
  return {
    load,
    inspect,
    start: begin,
    stop,
    list,
    sync,
    projects,
    accounts,
    unknown: () => unknown,
    blocked: () => blocked,
    block: () => {
      blocked = true
    },
    busy: () => configuring || queue.busy() || dm?.busy(),
    async decide(input) {
      valid(!configuring && verified)
      await queue.decide(input)
      pump()
      return { ok: true }
    },
    async connect(input) {
      configuring = true
      try {
        await connect(input)
      } finally {
        configuring = false
      }
    },
    async route(input) {
      configuring = true
      try {
        await route(input)
      } finally {
        configuring = false
      }
    },
  }
}
