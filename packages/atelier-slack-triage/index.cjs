'use strict'

const { randomBytes } = require('node:crypto')
const { createNotifications, watchedThreads, eventKey } = require('./notifications.cjs')
const { createHistory, earlier, taskStatus, valid } = require('./history.cjs')
const { identify, createSlack, SlackError, api, assertOrigin } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')
const { createGroupMentions } = require('./groups.cjs')
const { createDirectMessages } = require('./dm.cjs')

// The extension host exposes a single workspace SQLite store. Every connection has its own
// tables and indexes; only constant SQL, never values, is rewritten.
const tables = [
  'routes',
  'slot_guard',
  'cases',
  'events',
  'slack_subscriptions',
  'slack_notifications',
  'slack_messages',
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
// The Linear key they kept moved out with Linear issue writing (atelier-linear-tools) and is not read.
const legacy = { primary: { table: '', secret: '' }, secondary: { table: 'secondary_', secret: 'secondary-' } }
const savedAs = { user: 'userToken', app: 'appToken' }
const fields = [...Object.keys(savedAs), 'dm']
const direct = (channel) => channel === '*' || channel === 'dm'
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
// Two users may share a workspace. A workspace id and its verified host must still agree.
const overlaps = (a, b) => a.teamId === b.teamId ? a.host !== b.host || a.userId === b.userId : a.host === b.host
// Work that ended keeps its project for a while: its last draft may still wait for the person, and
// Outbox drops a draft once the project's access ends.
const grace = 7 * 86400000
const disabled = '工作區或專案綁定衝突，已停止同步。請核對原設定。'

exports.activate = (context) => {
  const ws = context.workspace
  const notices = require('./reconnect.cjs').reconnect(context, context.id + '.connection')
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
    const slot = createSlot({ ws, notices, db, id, release, revoke, others: () => slots.filter((s) => s !== slot) })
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
  context.onDispose(require('./operations.cjs').register(context,
    async origin => {
      await ready
      return slots.map(slot => slot.proposal(origin)).filter(Boolean)
    }, c => c.authorize()))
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
    async disconnect(selected) {
      drop(selected)
      selected.clear()
      await notices.remove(selected.id)
      // What stopped the others may have been this connection.
      settle(slots.filter((s) => s.conflict()))
    },
  }
  for (const name of ['list', 'channels', 'connect', 'disconnect', 'route', 'sync', 'skipRules']) {
    context.commands.register(context.id + '.' + name, async (input = {}) => {
      try {
        valid(ws.fromOwnView(), '請從 設定 → Slack 操作。')
        await ready
        valid(!closed)
        if (name === 'skipRules') return require('./skip-rules.cjs').command(slots, ws.intake, input)
        const { slot } = input
        if (name === 'list') {
          // A connection whose first token is still being checked is not one yet.
          const connections = slots.filter((s) => s.used()).map((s) => s.list())
          // The host lets only this view end a project grant.
          if (!configuring) for (const slot of slots) slot.tidy()
          return { connections }
        }
        const selected = slots.find((s) => s.id === slot)
        valid(selected || (name === 'connect' && slot === undefined), '請重新整理連線。')
        // A replaced token stops a connection until another item is picked for it.
        if (name === 'connect') valid(!selected?.conflict(), disabled)
        else if (name !== 'disconnect') valid(!selected.blocked(), disabled)
        valid(!configuring, '正在核對工作，請稍後重試。')
        if (name === 'sync') return await selected.sync()
        if (name === 'channels') return await selected.channels(input)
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
    e => {
      if (e instanceof SlackError && refused[e.message]) throw e
      valid(false, '無法驗證即時接收權杖所屬的 Slack 工作區。')
    },
  )
  valid(
    result.team_id === account.teamId &&
      typeof result.url === 'string' &&
      new URL(result.url).origin === new URL(account.url).origin,
    '即時接收權杖必須屬於相同的 Slack 工作區。',
  )
}

function createSlot({ ws, notices, db: store, id, release, revoke, others }) {
  const intake = ws.intake
  const old = legacy[id]
  const prefix = old ? old.table : id + '_'
  const db = scopedStore(store, prefix)
  db.exec(`CREATE TABLE IF NOT EXISTS routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL)`)
  let pin,
    conflict = false, // The stored records or connections contradict each other.
    mismatch = false, // The token now belongs to someone else. Picking another item resolves it.
    unknown = false
  const blocked = () => unknown || conflict || mismatch
  const stored = () =>
    db
      .prepare('SELECT data FROM routes ORDER BY channel')
      .all()
      .map((r) => JSON.parse(r.data))
  // Old routes without a validated binding stay visible and paused. So do routes of version 1.6 and
  // earlier that waited for a person in a review queue, or that took mentions and private messages
  // through the old intake: from 1.7 every message opens or follows up a task. A person must enable
  // them again, which starts a fresh collection window. Until then they keep their project's access.
  const routes = () =>
    stored().map((r) => {
      if (!r.binding) return { ...r, enabled: false }
      if (r.enabled && !r.unified && (direct(r.channel) || !r.auto)) return { ...r, enabled: false, held: true }
      return r
    })
  const present = (table) =>
    !!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(prefix + table)
  const put = (r) =>
    db.prepare('INSERT OR REPLACE INTO routes VALUES(?,?)').run(r.channel, JSON.stringify(r))
  const pinnedProject = () => stored().find((r) => direct(r.channel))?.projectId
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
      '這個 Slack 帳號已經連線，或工作區網址與現有連線不符。',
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
        if (direct(row.channel) && row.projectId !== pinnedProject())
          valid(rows.some(r => direct(r.channel) && r.independent === true && r.binding))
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
      for (const record of history.list())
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
      const fresh = {}
      // The DM and socket readers can share the same user credential.
      const source = kind === 'dm' && !has('dm') ? 'user' : kind
      let field = source
      try {
        const read = async (part) => {
          field = part
          try {
            const value = await token(part)
            delete problems[part]
            return value
          } catch (e) {
            if (!closed && started === generation) problems[part] = explain(e) || reasons.credential_vault_unavailable
            throw e
          }
        }
        fresh[kind] = await read(source)
        const current = await identify(fresh[kind], globalThis.fetch, scopes)
        if (closed || started !== generation) throw new SlackError('superseded')
        if (!pin || !same(pin, descriptor(current))) {
          mismatch = true
          stopReaders()
          throw new SlackError('invalid_identity')
        }
        await notices.healthy(id, source)
        if (socket) {
          fresh.app = await read('app')
          await verifyApp(fresh.app, current)
          if (!closed && started === generation) await notices.healthy(id, 'app')
        }
      } catch (e) {
        const denied = e instanceof SlackError && (refused[e.message] || e.message === 'invalid_identity')
        if (!closed && started === generation && pin && (denied || ['credential_not_granted', 'credential_not_found'].includes(e.code))) {
          const label = { user: '使用者權杖', dm: '私訊專用權杖', app: '即時接收權杖' }[field]
          await notices.failed(id, field, {
            title: 'Slack 需要重新連線 · ' + pin.host,
            body: '請為 ' + pin.userId + ' 重新選擇' + label + '。'
          })
        }
        throw e
      }
      if (closed || started !== generation) throw new SlackError('superseded')
      Object.assign(tokens, fresh)
    }
  }
  let closed = false,
    generation = 0, // Counts token changes, so an older check cannot stop a newer token.
    items = {}, // Vault grants by field.
    skipRules = [],
    saved = {},
    savedDm = {},
    tokens = {}, // Values of the current round, in memory only.
    problems = {},
    connection = {},
    dmConnection = {},
    dm,
    mentions,
    participation,
    groups,
    transport,
    dmError = null,
    configuring = false,
    notifiers = { main: [], dm: [] } // Each holds the batches of its route until they are due.
  const alive = () => !closed && !blocked()
  const has = (field) => !!(items[field] || (field === 'dm' ? savedDm.userToken : saved[savedAs[field]]))
  /** Direct messages use the ordinary token unless they have their own. */
  async function token(field) {
    const source = field === 'dm' && !has('dm') ? 'user' : field
    if (items[source]) return ws.credentials.read(items[source])
    return source === 'dm' ? savedDm.userToken : saved[savedAs[source]]
  }
  /** Who each token speaks for. Every picked item was checked against the pin. */
  function recognize() {
    const pinned = () => ({ teamId: pin.teamId, userId: pin.userId, url: 'https://' + pin.host + '/' })
    const known = ({ teamId, userId, url }) => (teamId ? { teamId, userId, url } : {})
    connection = items.user ? pinned() : known(saved)
    dmConnection = items.dm ? pinned() : savedDm.teamId ? known(savedDm) : connection
  }
  const history = createHistory({ db, intake })
  const dispatching = new Set()
  const dmOwner = (account) => account.teamId + ':' + account.userId
  /** Routes what one route collects to the host, which opens a task or finds the one that has the thread. */
  function notifier(account, channel, routed = false) {
    valid(typeof intake.route === 'function', '請先更新 Atelier。')
    return createNotifications({
      db,
      intake,
      ...account,
      dispatching,
      skipRules: () => skipRules.concat(...others().map(s => s.rules())),
      channel: routed,
      groups: () => groups?.ids() || [],
      route: () => alive() && routes().find((r) => r.channel === channel),
      legacy: (project, root, open) => history.task(project, root, open),
    })
  }
  // A stopped notifier may still be handing a batch over; closing waits for it.
  const draining = new Set()
  const retire = (kind) => {
    for (const n of notifiers[kind]) {
      n.stop()
      if (n.busy()) draining.add(n)
    }
    notifiers[kind] = []
  }
  function handing() {
    for (const n of draining) if (!n.busy()) draining.delete(n)
    return [...notifiers.main, ...notifiers.dm, ...draining].some((n) => n.busy())
  }
  function startDM() {
    dm?.stop()
    dm = null
    retire('dm')
    const route = routes().find((r) => r.channel === 'dm' && r.enabled)
    if (!closed && route) {
      if (!dmConnection.teamId || route.dmOwner !== dmOwner(dmConnection)) {
        dmError = '請重新連接原私訊工作區和帳號。'
        return
      }
      const notifications = notifier(dmConnection, 'dm')
      notifiers.dm = [notifications]
      dm = createDirectMessages({
        ...dmConnection,
        userToken: () => tokens.dm,
        notifications,
        verify: verify('dm'),
        db,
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
    retire('main')
    if (!connection.teamId || closed) return
    const tagged = routes().find((r) => r.channel === '*' && r.enabled)
    const enabled = routes().filter((r) => r.enabled && !direct(r.channel))
    const notify = tagged && notifier(connection, '*')
    const fromMentions = m => {
      if (closed || !notify) return false
      // Direct messages have their own reader. Do not send a tagged DM to a different project.
      if (m.channel.startsWith('D') || m.mpim) {
        const dmRoute = routes().find(r => r.channel === 'dm')
        if (dmRoute && dmRoute.projectId !== tagged.projectId) return false
        if (dmRoute?.enabled && dmRoute.dmOwner === dmOwner(connection) && notifiers.dm[0])
          return notifiers.dm[0].deliver({ ...m, dm: true })
      }
      return notify.deliver(m)
    }
    const channels = new Map(enabled.map((r) => [r.channel, notifier(connection, r.channel, true)]))
    notifiers.main = [notify, ...channels.values()].filter(Boolean)
    const reader = { ...connection, db, userToken: () => tokens.user, verify: verify('user') }
    if (tagged) {
      // Discover recent thread roots without submitting historical messages.
      const since = Math.max(0, tagged.autoSince - tagged.days * 86400000)
      participation = createMentions({ ...reader, since, participation: true, onMessage: (m) => {
        if (!m.channel.startsWith('D')) return fromMentions(m)
      } })
      participation.start()
      if (tagged.groups) {
        groups = createGroupMentions({ ...reader, since: tagged.groupsSince, onMessage: (m) => {
          return fromMentions(m)
        } })
        groups.start()
      }
      mentions = createMentions({ ...reader, since, onMessage: (m) => {
        return fromMentions(m)
      } })
      mentions.start()
    }
    if (!enabled.length && !tagged) return
    transport = createSlack({
      ...reader,
      sharedWorkspace: () => others().some(s => s.accounts().some(a => a.teamId === connection.teamId)),
      appToken: has('app') ? () => tokens.app : undefined,
      mentions: !!tagged,
      channels: enabled.map((r) => r.channel),
      daysByChannel: Object.fromEntries(enabled.map((r) => [r.channel, r.days])),
      subscriptions: notify?.threads,
      since: tagged?.autoSince,
      // A mention or a thread the owner takes part in goes where mentions go; the rest of a routed
      // channel goes to the channel's project.
      onMessage: async (m) => {
        if (await fromMentions(m)) return
        // A message an earlier version already took in stays with the work it did for it.
        if (history.known(m)) return
        await channels.get(m.channel)?.deliver(m)
      },
    })
    transport.start()
  }
  const row = () => store.prepare('SELECT data FROM connections WHERE id=?').get(id)
  const save = (rules = skipRules) =>
    store
      .prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify({ items, ...(rules.length && { skipRules: rules }) }))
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
      if (row()) ({ items, skipRules = [] } = JSON.parse(row().data))
      if (old) {
        saved = (await ws.secrets.read(old.secret + 'connection')) || {}
        savedDm = (await ws.secrets.read(old.secret + 'dm-connection')) || {}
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
  function stopReaders() {
    retire('main')
    retire('dm')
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
    let obsolete
    try {
      if (picked === null) valid(field === 'dm' ? connection.teamId : field !== 'user')
      else {
        const value = await ws.credentials.read(picked)
        if (field === 'app') {
          valid(connection.teamId, '請先選擇 Slack 使用者權杖。')
          await verifyApp(value, connection)
        } else reserve(await identify(value, globalThis.fetch, field === 'dm' ? dmScopes : []))
      }
      valid(!closed && !conflict && !unknown)
      // The Linear key of version 1.6 is let go with the next change.
      const { [field]: _, linear, ...rest } = items
      items = picked ? { ...rest, [field]: picked } : rest
      save()
      obsolete = linear
      await forget(field)
    } finally {
      release(picked)
      release(previous)
      release(obsolete)
    }
    recognize()
    generation++
    if (picked) await notices.healthy(id, field)
    mismatch = false
    problems = {}
    dmError = null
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
      return routes().some(
        (r) => (r.enabled || r.held) && [r, ...earlier(r)].some((p) => p.projectId === project),
      )
    } catch {
      return true
    }
  }
  /** Whether a route still has something under way in a project it left. */
  function unfinished(route, { projectId, threads = [] }) {
    const recent = Date.now() - grace
    if (history.needs(projectId, route.channel, recent)) return true
    const mine = (x) => (direct(route.channel) ? direct(x.routeKey || '*') : x.routeKey === route.channel)
    if (direct(route.channel) && present('dm_heads')) {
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
          if (x.projectId !== projectId || !mine(x)) return false
          if (x.updatedAt >= recent) return true
          return task ? taskStatus(intake, projectId, task) === 'in_progress' : x.createdAt >= route.autoSince
        }) || watching(projectId).some((thread) => threads.includes(thread))
      )
    } catch {
      return false
    }
  }
  const watching = (projectId) => watchedThreads(intake, projectId, 'https://' + pin.host)
  /** Lets go of earlier projects of a route once their work is done. */
  function tidy() {
    if (!alive()) return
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
    const { projectId: from, workflowId } = row
    let threads = []
    try {
      threads = watching(from)
    } catch {} // Archived: nothing there can be reached.
    return [...(row.previous || []).filter((p) => p.projectId !== projectId), { projectId: from, workflowId, threads }]
  }
  // Fetch just one page, only on request, with this connection's verified token.
  async function channels({ cursor = '', privateChannels = false }) {
    valid(connection.teamId && typeof cursor === 'string' && cursor.length <= 2048 && typeof privateChannels === 'boolean')
    const before = generation
    await verify('user')()
    const response = await api(globalThis.fetch, tokens.user, 'conversations.list', {
      team_id: pin.teamId, types: privateChannels ? 'private_channel' : 'public_channel',
      exclude_archived: 'true', limit: '150', ...(cursor && { cursor }),
    }, new AbortController().signal)
    valid(!closed && before === generation && !blocked() && Array.isArray(response.channels))
    assertOrigin(response, pin.teamId, connection.url)
    const options = []
    for (const row of response.channels) {
      if (!row || row.is_im || row.is_mpim || row.is_archived || !/^[CG][A-Z0-9]{5,24}$/.test(row.id)) continue
      if (row.context_team_id && row.context_team_id !== pin.teamId) continue
      options.push({ id: row.id, name: typeof row.name === 'string' ? row.name.slice(0, 128) : row.id })
    }
    const next = response.response_metadata?.next_cursor
    return { options, cursor: typeof next === 'string' && next && next !== cursor ? next : null }
  }
  async function route(input) {
    const { channel, projectId, enabled } = input
    const workflowId = input.workflowId || ''
    valid(
      (channel === 'dm' ? dmConnection.teamId || !enabled : connection.teamId) &&
        typeof channel === 'string' &&
        (direct(channel) || /^[CG][A-Z0-9]{5,24}$/.test(channel)),
    )
    const rows = routes(),
      old = rows.find((r) => r.channel === channel)
    if (input.remove === true) valid(!direct(channel) && old && !enabled && old.projectId === projectId)
    if (input.create === true) valid(!old || old.removed, '這個頻道已有同步規則。')
    // Channels look back as far as before to find threads people still answer; private messages only
    // take what arrives.
    const days = input.days ?? old?.days ?? (channel === 'dm' ? 1 : 30)
    valid(Number.isInteger(days) && days >= 1 && days <= 365 && typeof enabled === 'boolean')
    if (channel === 'dm') valid(!workflowId && days === 1)
    if (channel === 'dm') valid(enabled || !!old)
    if (enabled) valid(typeof intake.route === 'function', '請先更新 Atelier。')
    if (enabled) await (channel === 'dm' ? verify('dm', dmScopes) : verify('user'))()
    const available = intake.projects()
    const project = available.find((p) => p.id === projectId)
    // Older settings forms explicitly promised to move these routes together.
    // Once separated, a stale form must never silently redirect the other source.
    const together = direct(channel) && input.independent !== true && !rows.some(r => direct(r.channel) && r.independent)
    const affected = () =>
      stored().filter((r) => r.channel === channel || (together && direct(r.channel)))
    if (enabled || affected().some((r) => r.projectId !== projectId)) valid(project)
    if (enabled) valid(!workflowId || project.workflows.some((w) => w.id === workflowId))
    const time = Date.now()
    const tagsGroups = channel === '*' && input.groups === true
    const moving = affected().filter((r) => r.projectId !== projectId)
    // What arrived before the change is still handled, in the project that fits it.
    const kept = old?.enabled && enabled
    const value = {
      unified: true,
      ...(direct(channel) && !together && { independent: true }),
      ...(!direct(channel) && input.remove === true && { removed: true }),
      ...(tagsGroups ? { groups: true, groupsSince: kept && old.groups ? old.groupsSince : time } : {}),
      channel,
      projectId,
      workflowId,
      teamKey: '',
      owner: '',
      rules: '',
      days,
      auto: true,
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
  function list() {
    if (conflict || unknown)
      return {
        id,
        projects: [],
        routes: [],
        connection: pin ? { teamId: pin.teamId, userId: pin.userId, url: 'https://' + pin.host + '/' } : connection,
        dmConnection: {},
        credentials: {},
        conflict: true,
        blocked: true,
        sync: { error: disabled },
      }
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
    if ([...notifiers.main, ...notifiers.dm].some((n) => n.failed()))
      sync.error ||= '無法把 Slack 訊息交給 Atelier，稍後自動重試。'
    const grouped = groups?.status().error
    if (grouped)
      sync.error ||= grouped === 'missing_scope' ? '請替 Slack 使用者權杖增加 usergroups:read 並重新授權。' : grouped
    if (dm) {
      const info = dm.status()
      if (info.error === 'missing_scope') info.error = '私訊需要 search:read 和 im:history，請重新授權。'
      else if (info.error) info.error = '私訊同步失敗（' + info.error + '）'
      else if (info.history?.includes('missing_scope'))
        info.error =
          '私訊搜尋已啟用，歷史同步缺少權限。請檢查 im:read、im:history、mpim:read 和 mpim:history。'
      else if (info.history?.some(Boolean))
        info.error = '私訊歷史同步失敗（' + info.history.filter(Boolean).join('、') + '），稍後自動重試。'
      if (!transport) Object.assign(sync, info, { connected: false })
      sync.dm = info
      sync.error ||= info.error
      sync.gap ||= info.gap
    }
    const { teamId, userId, url } = dmConnection
    return {
      id,
      blocked: blocked(),
      credentials: Object.fromEntries(fields.map((field) => [field, credential(field)])),
      pinnedProjectId: pinnedProject(),
      projects: intake.projects(),
      dmConnection: teamId ? { teamId, userId, url } : {},
      routes: routes().filter(r => !r.removed).map(({ channel, projectId, workflowId, days, enabled, groups, held, previous }) => {
        const open = earlier({ previous }).map(({ projectId }) => ({ projectId }))
        return {
          channel,
          projectId,
          workflowId,
          days,
          enabled,
          ...(groups && { groups }),
          ...(held && { held }),
          ...(open.length && { previous: open }),
        }
      }),
      connection,
      sync: {
        ...sync,
        error:
          (mismatch && '保管庫項目的權杖換成了另一個 Slack 帳號，已停止同步。請重新選擇。') ||
          Object.values(problems)[0] ||
          dmError ||
          refused[sync.error] ||
          sync.error ||
          (routes().some((r) => r.held) || stored().some((r) => !r.binding && r.enabled)
            ? '舊版設定已暫停，請確認專案後重新啟用。'
            : null),
      },
    }
  }
  async function sync() {
    valid(transport || dm, '請先連接 Slack 並啟用接收。')
    await Promise.all([mentions?.poll(), participation?.poll(), groups?.poll(), dm?.poll()])
    await transport?.poll()
    // What this round read goes now, one batch per conversation or thread; a failure shows in the status.
    await Promise.allSettled([...notifiers.main, ...notifiers.dm].map((n) => n.flush()))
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
    channels,
    needs,
    tidy,
    accounts,
    unknown: () => unknown,
    conflict: () => conflict || unknown,
    blocked,
    rules: () => skipRules,
    saveRules(rules) {
      valid(!unknown && !closed)
      save(rules)
      skipRules = rules
    },
    skipSource(source) {
      if (!pin || blocked() || !source?.taskId || !source.projectId || typeof source.target !== 'string') return
      const match = /^https:\/\/([a-z0-9-]+\.slack\.com)\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?|$)/.exec(source.target)
      if (!match || match[1] !== pin.host || !present('slack_notifications')) return
      const channel = match[2], ts = match[3] + '.' + match[4], owner = dmOwner(pin)
      const event = eventKey(owner, channel, ts)
      const record = db.prepare("SELECT project,task,data FROM slack_notifications WHERE owner=? AND event=? ORDER BY task='' LIMIT 1")
        .get(owner, event)
      if (!record || record.project !== source.projectId || record.task !== source.taskId ||
          JSON.parse(record.data).url !== source.target) return
      const message = present('slack_messages') && db.prepare('SELECT * FROM slack_messages WHERE owner=? AND channel=? AND ts=?')
        .get(owner, channel, ts)
      const user = message?.batch === event && message.state === 'sent' ? JSON.parse(message.data).user : ''
      return { team: pin.teamId, host: pin.host, projectId: record.project, channel, user: user === pin.userId ? '' : user }
    },
    proposal(origin) {
      if (!pin || blocked() || !items.user) return null
      const saved = routes()
      const projects = saved.filter(r => !r.removed).map(r => r.projectId)
      if (saved.length && !projects.length) return null
      if (!require('./requests.cjs').allowed(ws, origin, items.user, projects)) return null
      return {
        account: id, credential: items.user, label: pin.host + ' · ' + pin.userId,
        authorize: async () => {
          await verify('user')()
          return 'Bearer ' + tokens.user
        },
      }
    },
    uses: (grant) => Object.values(items).includes(grant),
    block: () => {
      conflict = true
    },
    busy: () => configuring || dm?.busy() || handing(),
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
