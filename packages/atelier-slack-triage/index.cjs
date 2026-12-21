'use strict'

const { randomBytes } = require('node:crypto')
const { createNotifications, watchedThreads } = require('./notifications.cjs')
const { createTriage, earlier, taskStatus, valid } = require('./triage.cjs')
const { identify, createSlack, SlackError, api } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')
const { createGroupMentions } = require('./groups.cjs')
const { createDirectMessages } = require('./dm.cjs')
const { linear } = require('./linear.cjs')

// The extension host exposes a single workspace SQLite store. Every connection has its own
// tables and indexes; only constant SQL, never values, is rewritten.
const tables = [
  'routes',
  'slot_guard',
  'cases',
  'events',
  'slack_subscriptions',
  'slack_notifications',
  'slack_read_cursors',
  'slack_read_limits',
  'slack_envelopes',
  'slack_mention_sync',
  'slack_mention_seen',
  'dm_sync',
  'dm_heads',
  'dm_drafts',
]
const indexes = ['by_thread', 'by_message', 'by_root', 'slack_read_due', 'slack_envelope_age']
const names = new RegExp('\\b(?:' + [...tables, ...indexes].join('|') + ')\\b', 'g')
function scopedStore(db, prefix) {
  const scope = (sql) => sql.replace(names, prefix + '$&')
  return { exec: (sql) => db.exec(scope(sql)), prepare: (sql) => db.prepare(scope(sql)) }
}
// Version 1.5 and earlier had two fixed slots with tokens in the extension's own secrets. A slot that
// was used is a connection under the same id, and a saved token works until a vault item replaces it.
const legacy = { primary: { table: '', secret: '' }, secondary: { table: 'secondary_', secret: 'secondary-' } }
const savedAs = { user: 'userToken', app: 'appToken', linear: 'linearToken' }
const fields = [...Object.keys(savedAs), 'dm']
const dmScopes = ['search:read', 'im:history']
const refused = Object.fromEntries(
  ['not_authed', 'invalid_auth', 'token_revoked', 'token_expired', 'account_inactive'].map((code) => [
    code,
    'Slack 權杖無效，請更換保管庫項目。',
  ]),
)
const reasons = {
  credential_not_granted: '請重新選擇保管庫項目。',
  credential_not_found: '保管庫項目已刪除，請重新選擇。',
  credential_vault_unavailable: '保管庫目前無法解密這個項目。',
  missing_scope: '私訊需要 search:read 和 im:history，請重新授權。',
  invalid_identity: '請使用原 Slack 工作區和帳號的使用者權杖。',
  ...refused,
}
const explain = (e) => reasons[e?.code] || reasons[e?.message]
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
// Work that ended keeps its project for a while: its last draft may still wait for the person, and
// Outbox drops a draft once the project's access ends.
const grace = 7 * 86400000
const disabled = '工作區或專案綁定衝突，已停止同步。請核對原設定。'

exports.activate = (context) => {
  const ws = context.workspace
  const db = ws.openStore()
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  db.exec('CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  let closed = false,
    configuring = false,
    slots = []
  // Connections share the package's grants, so one goes back only when no connection uses it.
  const release = (credential) => {
    if (credential && !slots.some((s) => s.uses(credential))) ws.credentials.release(credential)
  }
  // So do project grants: one ends when no connection has a route or open work left there.
  const revoke = (projects) => {
    for (const project of new Set(projects))
      if (!slots.some((s) => s.needs(project))) ws.intake.authorize(project, false)
  }
  function add(id) {
    const slot = createSlot({ ws, db, id, release, revoke, others: () => slots.filter((s) => s !== slot) })
    slots.push(slot)
    return slot
  }
  function drop(slot) {
    slots = slots.filter((s) => s !== slot)
    slot.stop()
  }
  /** Checks the given connections against all others and starts the sound ones. */
  function settle(list) {
    for (const slot of list) slot.inspect()
    if (slots.some((s) => s.unknown())) for (const slot of slots) slot.block()
    for (const slot of list) slot.start()
  }
  const ready = (async () => {
    const stored = db.prepare('SELECT id FROM connections ORDER BY rowid').all()
    for (const id of new Set([...Object.keys(legacy), ...stored.map((r) => r.id)])) add(id)
    await Promise.all(slots.map((s) => s.load()))
    if (closed) return
    for (const slot of slots) if (!slot.used()) drop(slot)
    settle(slots)
  })()
  context.onDispose(() => {
    closed = true
    for (const slot of slots) slot.stop()
    const finish = () => {
      if (configuring || slots.some((s) => s.busy())) setTimeout(finish, 250).unref()
      else db.close()
    }
    finish()
  })
  const configure = {
    /** A new connection starts with the person's own Slack token. */
    async connect(selected, input) {
      const slot = selected || add('s' + randomBytes(8).toString('hex'))
      try {
        await slot.connect(input)
      } catch (e) {
        if (!selected) {
          drop(slot)
          slot.clear()
        }
        throw e
      }
      return { id: slot.id }
    },
    async route(selected, input) {
      await selected.route(input)
    },
    disconnect(selected) {
      drop(selected)
      selected.clear()
      // What stopped the others may have been this connection.
      settle(slots.filter((s) => s.conflict()))
    },
  }
  for (const name of ['list', 'connect', 'disconnect', 'route', 'sync', 'decide']) {
    context.commands.register(context.id + '.' + name, async (input = {}) => {
      try {
        valid(ws.fromOwnView(), '請從 Slack 回饋畫面操作。')
        await ready
        valid(!closed)
        const { slot, taskId } = input
        if (name === 'list') {
          valid(taskId === undefined || (typeof taskId === 'string' && !!taskId.trim()))
          // A connection whose first token is still being checked is not one yet.
          const connections = slots.filter((s) => s.used()).map((s) => s.list(input))
          // The host lets only this view end a project grant.
          if (!taskId && !configuring) for (const slot of slots) slot.tidy()
          return taskId ? { connections: [], items: connections.flatMap((c) => c.items) } : { connections }
        }
        const selected = slots.find((s) => s.id === slot)
        valid(selected || (name === 'connect' && slot === undefined), '請重新整理連線。')
        // A replaced token stops a connection until another item is picked for it.
        if (name === 'connect') valid(!selected?.conflict(), disabled)
        else if (name !== 'disconnect') valid(!selected.blocked(), disabled)
        valid(!configuring, '正在核對工作，請稍後重試。')
        if (name === 'sync' || name === 'decide') return await selected[name](input)
        valid(!selected?.busy(), '正在核對工作，請稍後重試。')
        configuring = true
        try {
          return (await configure[name](selected, input)) || { ok: true }
        } finally {
          configuring = false
        }
      } catch (e) {
        const message =
          explain(e) ||
          (typeof e?.message === 'string' && /^[\p{Script=Han}]/u.test(e.message) && e.message.length < 128
            ? e.message
            : '無法處理，請確認連線、工作區權限與設定。')
        throw new context.commands.ValidationError(message)
      }
    })
  }
}

async function verifyApp(appToken, account) {
  const result = await api(globalThis.fetch, appToken, 'auth.test', {}, new AbortController().signal).catch(
    () => valid(false, '無法驗證即時接收權杖所屬的 Slack 工作區。'),
  )
  valid(
    result.team_id === account.teamId &&
      typeof result.url === 'string' &&
      new URL(result.url).origin === new URL(account.url).origin,
    '即時接收權杖必須屬於相同的 Slack 工作區。',
  )
}

function createSlot({ ws, db: store, id, release, revoke, others }) {
  const intake = ws.intake
  const old = legacy[id]
  const prefix = old ? old.table : id + '_'
  const db = scopedStore(store, prefix)
  db.exec(`CREATE TABLE IF NOT EXISTS routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL)`)
  let pin,
    conflict = false, // The stored records or connections contradict each other.
    mismatch = false, // The token now belongs to someone else. Picking another item resolves it.
    unknown = false,
    verified = false
  const blocked = () => unknown || conflict || mismatch
  const stored = () =>
    db
      .prepare('SELECT data FROM routes ORDER BY channel')
      .all()
      .map((r) => JSON.parse(r.data))
  // Old routes without a validated binding stay visible and paused. A person
  // must explicitly enable them, which starts a fresh collection window.
  const routes = () => stored().map((r) => (r.binding ? r : { ...r, enabled: false }))
  const present = (table) =>
    !!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(prefix + table)
  const put = (r) =>
    db.prepare('INSERT OR REPLACE INTO routes VALUES(?,?)').run(r.channel, JSON.stringify(r))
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
      !others().some((s) => s.accounts().some((a) => overlaps(a, owner))),
      '這個 Slack 工作區已經連線。',
    )
    if (!pin) {
      db.prepare('INSERT INTO slot_guard VALUES(1,?)').run(JSON.stringify(owner))
      pin = owner
    }
  }
  function inspect() {
    if (unknown) return
    conflict = false
    try {
      const all = accounts()
      const rows = stored()
      const peers = others().flatMap((s) => s.accounts())
      for (const owner of all)
        valid(all.every((a) => same(a, owner)) && !peers.some((a) => overlaps(a, owner)))
      for (const row of rows) {
        const cred = row.channel === 'dm' ? dmConnection : connection
        valid(cred.teamId)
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
      const allowed = new Set(rows.flatMap((r) => [r, ...(r.previous || [])]).map((r) => r.projectId))
      for (const record of queue.list())
        valid(allowed.has(record.projectId) && new URL(record.url).hostname === identity?.host)
      if (present('dm_drafts')) {
        for (const row of db.prepare('SELECT owner,data FROM dm_drafts').all()) {
          const item = JSON.parse(row.data)
          valid(
            row.owner === dmOwner(dmConnection) &&
              allowed.has(item.projectId) &&
              new URL(item.url).hostname === identity?.host,
          )
        }
      }
      if (present('slack_notifications')) {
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
      conflict = true
    }
  }
  /** Reads the token again for each round, so a value replaced in the vault applies at once. */
  function verify(kind, scopes) {
    const started = generation
    return async (socket = false) => {
      if (kind === 'user' && !socket) verified = false
      const fresh = {}
      const part = socket ? 'app' : kind
      try {
        fresh[kind] = await token(kind)
        if (socket) fresh.app = await token('app')
        delete problems[part]
      } catch (e) {
        problems[part] = explain(e) || reasons.credential_vault_unavailable
        throw e
      }
      const current = await identify(fresh[kind], globalThis.fetch, scopes)
      if (started !== generation) throw new SlackError('superseded')
      if (!pin || !same(pin, descriptor(current))) {
        mismatch = true
        stopReaders()
        throw new SlackError('invalid_identity')
      }
      if (socket) await verifyApp(fresh.app, current)
      Object.assign(tokens, fresh)
      if (kind === 'user') verified = true
    }
  }
  let closed = false,
    generation = 0, // Counts token changes, so an older check cannot stop a newer token.
    items = {}, // Vault grants by field.
    who = null, // The Linear account.
    saved = {},
    savedDm = {},
    tokens = {}, // Values of the current round, in memory only.
    problems = {},
    linearSeen,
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
  const alive = () => !closed && !blocked()
  const has = (field) => !!(items[field] || (field === 'dm' ? savedDm.userToken : saved[savedAs[field]]))
  /** Direct messages use the ordinary token unless they have their own. */
  async function token(field) {
    const source = field === 'dm' && !has('dm') ? 'user' : field
    if (items[source]) return ws.credentials.read(items[source])
    return source === 'dm' ? savedDm.userToken : saved[savedAs[source]]
  }
  /** A replaced Linear key must still be the same person before anything is written with it. */
  async function linearToken() {
    const value = await token('linear')
    if (items.linear && value !== linearSeen) {
      const person = await linear(value).identity()
      valid(person.org === who.org && person.id === who.id, '請使用原 Linear 帳號。')
      linearSeen = value
    }
    return value
  }
  /** Who each token speaks for. Every picked item was checked against the pin. */
  function recognize() {
    const pinned = () => ({ teamId: pin.teamId, userId: pin.userId, url: 'https://' + pin.host + '/' })
    const known = ({ teamId, userId, url }) => (teamId ? { teamId, userId, url } : {})
    connection = items.user ? pinned() : known(saved)
    dmConnection = items.dm ? pinned() : savedDm.teamId ? known(savedDm) : connection
  }
  const queue = createTriage({
    db,
    intake,
    tracker: () => linear(linearToken),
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
      legacy: (project, root, open) =>
        previous
          .all(root)
          .map((x) => JSON.parse(x.payload))
          .find(
            (x) =>
              x.projectId === project &&
              x.taskId &&
              x.state === 'linked' &&
              (open ? ['in_progress'] : ['done', 'in_progress']).includes(
                taskStatus(intake, project, x.taskId),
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
        userToken: () => tokens.dm,
        notifications: notifications(dmConnection, route),
        verify: verify('dm'),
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
    const reader = { ...connection, db, userToken: () => tokens.user, verify: verify('user') }
    // Discover recent thread roots without submitting historical messages.
    const discoverSince = notify ? Math.max(0, direct.autoSince - direct.days * 86400000) : direct?.autoSince
    if (direct && connection.teamId && !closed) {
      if (notify) {
        participation = createMentions({
          ...reader,
          since: discoverSince,
          participation: true,
          onMessage: (m) => {
            if (!closed && !m.channel.startsWith('D')) return notify.deliver(m)
          },
        })
        participation.start()
        if (direct.groups) {
          groups = createGroupMentions({
            ...reader,
            since: direct.groupsSince,
            onMessage: (m) => {
              if (!closed) return notify.deliver(m)
            },
          })
          groups.start()
        }
      }
      mentions = createMentions({
        ...reader,
        since: discoverSince,
        onMessage: (m) => {
          if (!closed) return notify ? notify.deliver(m) : queue.ingest(m)
        },
      })
      mentions.start()
    }
    if ((!enabled.length && !direct) || !connection.teamId || closed) return
    transport = createSlack({
      ...reader,
      appToken: has('app') ? () => tokens.app : undefined,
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
  const row = () => store.prepare('SELECT data FROM connections WHERE id=?').get(id)
  const save = () =>
    store
      .prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify({ items, who }))
  /** Forgets one token of version 1.5 and keeps the others of the same record. */
  async function forget(field) {
    if (field === 'dm') {
      if (savedDm.userToken) ws.secrets.remove(old.secret + 'dm-connection')
      savedDm = {}
    } else if (saved[savedAs[field]]) {
      const { [savedAs[field]]: _, ...rest } = saved
      if (Object.values(savedAs).some((name) => rest[name])) await ws.secrets.write(old.secret + 'connection', rest)
      else ws.secrets.remove(old.secret + 'connection')
      saved = rest
    }
  }
  async function load() {
    try {
      const guard = db.prepare('SELECT data FROM slot_guard WHERE id=1').get()
      if (guard) pin = JSON.parse(guard.data)
      if (row()) ({ items, who } = JSON.parse(row().data))
      if (old) {
        saved = (await ws.secrets.read(old.secret + 'connection')) || {}
        savedDm = (await ws.secrets.read(old.secret + 'dm-connection')) || {}
        who ||= saved.who || null
        // Finish a change that stopped between the vault item and the saved token.
        for (const field of fields) if (items[field]) await forget(field).catch(() => {})
      }
      recognize()
      accounts()
      stored()
    } catch {
      unknown = true
    }
  }
  function used() {
    if (unknown || row()) return true
    if (!accounts().length && !stored().length) return false
    save()
    return true
  }
  function begin() {
    if (!alive()) return
    try {
      start()
      startDM()
    } catch {
      conflict = true
      stopReaders()
    }
  }
  function pump() {
    if (!alive() || !verified || configuring || !connection.teamId) return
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
  function credential(field) {
    if (items[field]) return ws.credentials.describe(items[field]) || { missing: true }
    return has(field) ? { saved: true } : null
  }
  /** Picks a vault item for one token. `null` takes an optional token away. */
  async function connect({ field = 'user', credential: picked }) {
    valid(fields.includes(field))
    const previous = items[field]
    try {
      let person = who
      if (picked === null) {
        valid(field === 'dm' ? connection.teamId : field !== 'user')
        valid(
          field !== 'linear' || !stored().some((r) => r.enabled && r.teamKey),
          '請先清空已啟用頻道的 Linear 團隊代號。',
        )
      } else {
        const value = await ws.credentials.read(picked)
        if (field === 'linear') {
          person = await linear(value).identity()
          valid(!who || (who.org === person.org && who.id === person.id), '請使用原 Linear 帳號。')
        } else if (field === 'app') {
          valid(connection.teamId, '請先選擇 Slack 使用者權杖。')
          await verifyApp(value, connection)
        } else reserve(await identify(value, globalThis.fetch, field === 'dm' ? dmScopes : []))
      }
      valid(!closed && !conflict && !unknown)
      const { [field]: _, ...rest } = items
      items = picked ? { ...rest, [field]: picked } : rest
      who = person
      save()
      await forget(field)
    } finally {
      release(picked)
      release(previous)
    }
    recognize()
    generation++
    mismatch = false
    problems = {}
    linearSeen = lastError = dmError = null
    if (field === 'user') verified = true
    start()
    startDM()
  }
  /** Ends the connection: its records, project access, saved tokens and vault grants. */
  function clear() {
    if (!unknown) revoke(stored().flatMap((r) => [r, ...earlier(r)]).map((r) => r.projectId))
    for (const table of tables) if (present(table)) store.exec('DROP TABLE ' + prefix + table)
    store.prepare('DELETE FROM connections WHERE id=?').run(id)
    if (old) for (const key of ['connection', 'dm-connection']) ws.secrets.remove(old.secret + key)
    for (const grant of Object.values(items)) release(grant)
  }
  /** Whether a route or its unfinished work uses a project. Records that cannot be read keep it. */
  function needs(project) {
    try {
      return routes().some((r) => r.enabled && [r, ...earlier(r)].some((p) => p.projectId === project))
    } catch {
      return true
    }
  }
  /** Whether a route still has something under way in a project it left. */
  function unfinished(route, { projectId, threads = [] }) {
    const recent = Date.now() - grace
    if (queue.needs(projectId, route.channel, recent)) return true
    if (route.channel !== '*' && route.channel !== 'dm') return false
    if (present('dm_heads')) {
      const heads = db.prepare('SELECT 1 FROM dm_heads WHERE project=? AND due IS NOT NULL')
      if (heads.get(projectId)) return true
    }
    const records = []
    if (present('slack_notifications')) records.push(...db.prepare('SELECT task,data FROM slack_notifications').all())
    if (present('dm_drafts')) records.push(...db.prepare('SELECT task,data FROM dm_drafts').all())
    try {
      return (
        records.some(({ task, data }) => {
          const x = JSON.parse(data)
          if (x.projectId !== projectId) return false
          if (x.updatedAt >= recent) return true
          return task ? taskStatus(intake, projectId, task) === 'in_progress' : x.createdAt >= route.autoSince
        }) || watching(projectId).some((thread) => threads.includes(thread))
      )
    } catch {
      return false
    }
  }
  const watching = (projectId) => watchedThreads(intake, projectId, 'https://' + pin.host)
  /** Moves reports nobody worked on to the route's project and lets go of earlier projects that are done. */
  function tidy() {
    if (!alive()) return
    queue.rehome()
    const left = []
    for (const r of routes()) {
      if (!r.enabled) continue
      const done = earlier(r).filter((p) => !unfinished(r, p))
      if (!done.length) continue
      for (const p of done) {
        p.closed = true
        delete p.threads
        left.push(p.projectId)
      }
      put(r)
    }
    revoke(left)
  }
  /** The projects a route used before, with the settings its open work there still runs under. */
  function leave(row, projectId) {
    const { projectId: from, workflowId, teamKey, owner } = row
    let threads = []
    try {
      if (row.unified) threads = watching(from)
    } catch {} // Archived: nothing there can be reached.
    return [
      ...(row.previous || []).filter((p) => p.projectId !== projectId),
      { projectId: from, workflowId, teamKey, owner, threads },
    ]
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
    if (channel === 'dm') valid(enabled || routes().some((r) => r.channel === channel))
    if (enabled) await (channel === 'dm' ? verify('dm', dmScopes) : verify('user'))()
    const available = intake.projects()
    const project = available.find((p) => p.id === projectId)
    // Direct mentions and direct messages share one project, so they move together.
    const direct = channel === 'dm' || channel === '*'
    const affected = () =>
      stored().filter((r) => r.channel === channel || (direct && ['*', 'dm'].includes(r.channel)))
    if (enabled || affected().some((r) => r.projectId !== projectId)) valid(project)
    if (enabled) {
      valid(!workflowId || project.workflows.some((w) => w.id === workflowId))
      if (teamKey) {
        valid(has('linear'), '請先選擇 Linear API 金鑰。')
        await linear(linearToken).teamInfo(teamKey, owner)
      }
    }
    const rows = routes(),
      old = rows.find((r) => r.channel === channel)
    const time = Date.now()
    const unified = (channel === '*' || channel === 'dm') && input.unified === true
    if (enabled && unified) valid(typeof intake.route === 'function', '請先更新 Atelier 以使用統一通知。')
    if (enabled && direct)
      valid(
        !rows.some(
          (r) =>
            r.channel !== channel && ['*', 'dm'].includes(r.channel) && r.enabled && !!r.unified !== unified,
        ),
        '請先暫停另一項同步，再一起啟用統一通知。',
      )
    const tagsGroups = channel === '*' && unified && input.groups === true
    const moving = affected().filter((r) => r.projectId !== projectId)
    // What arrived before the change is still handled, in the project that fits it.
    const kept = old?.enabled && enabled && (direct || (old.projectId !== projectId && (old.auto || !auto)))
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
      autoSince: kept ? old.autoSince : time,
    }
    valid(alive() && pin)
    problems = {}
    const grant = (id) => available.some((p) => p.id === id) && intake.authorize(id, true)
    for (const r of moving) grant(r.projectId)
    const before = moving.find((r) => r.channel === channel)
    const previous = before ? leave(before, projectId) : old?.previous
    const twin = moving.find((r) => r.channel !== channel)
    const saved = [{ ...value, ...(previous && { previous }) }]
    if (twin)
      saved.push({
        ...twin,
        projectId,
        workflowId: project.workflows.some((w) => w.id === twin.workflowId) ? twin.workflowId : '',
        ...(twin.binding && { binding: { ...twin.binding, projectId } }),
        previous: leave(twin, projectId),
      })
    for (const r of saved)
      if (r.enabled && r.binding) for (const p of [r, ...earlier(r)]) grant(p.projectId)
    store.exec('BEGIN IMMEDIATE')
    try {
      saved.forEach(put)
      store.exec('COMMIT')
    } catch (e) {
      store.exec('ROLLBACK')
      throw e
    }
    tidy()
    revoke(saved.flatMap((r) => [r, ...earlier(r)]).map((r) => r.projectId))
    if (channel !== 'dm' || twin) start()
    if (channel === 'dm' || twin) startDM()
  }
  function list({ taskId }) {
    if (conflict || unknown)
      return {
        id,
        projects: [],
        routes: [],
        connection: pin ? { teamId: pin.teamId, userId: pin.userId, url: 'https://' + pin.host + '/' } : connection,
        dmConnection: {},
        credentials: {},
        items: [],
        conflict: true,
        blocked: true,
        sync: { error: disabled },
      }
    const items = queue.list(taskId)
    if (pin && present('slack_notifications')) {
      const records = db
        .prepare("SELECT data FROM slack_notifications WHERE owner=? AND task<>'' AND (? IS NULL OR task=?)")
        .all(dmOwner(pin), taskId ?? null, taskId ?? null)
      items.push(...records.map((r) => JSON.parse(r.data)))
      items.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    const { teamId, userId, url } = dmConnection
    if (teamId && present('dm_drafts')) {
      const rows = db
        .prepare('SELECT data FROM dm_drafts WHERE owner=? AND (? IS NULL OR task=?)')
        .all(teamId + ':' + userId, taskId ?? null, taskId ?? null)
      items.push(...rows.map((r) => JSON.parse(r.data)))
      items.sort((a, b) => b.updatedAt - a.updatedAt)
    }
    if (taskId) return { items }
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
      id,
      blocked: blocked(),
      credentials: Object.fromEntries(fields.map((field) => [field, credential(field)])),
      pinnedProjectId: pinnedProject(),
      projects: intake.projects(),
      dmConnection: teamId ? { teamId, userId, url } : {},
      routes: routes().map(({ since, autoSince, groupsSince, dmOwner, binding, previous, ...r }) => {
        const open = earlier({ previous }).map(({ projectId, teamKey }) => ({ projectId, teamKey }))
        return open.length ? { ...r, previous: open } : r
      }),
      connection,
      sync: {
        ...sync,
        error:
          (mismatch && '保管庫項目的權杖換成了另一個 Slack 帳號，已停止同步。請重新選擇。') ||
          Object.values(problems)[0] ||
          dmError ||
          lastError ||
          refused[sync.error] ||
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
    id,
    load,
    used,
    inspect,
    clear,
    start: begin,
    stop,
    list,
    sync,
    needs,
    tidy,
    accounts,
    unknown: () => unknown,
    conflict: () => conflict || unknown,
    blocked,
    uses: (grant) => Object.values(items).includes(grant),
    block: () => {
      conflict = true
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
