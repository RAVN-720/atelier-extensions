'use strict'

const { api, SlackError, assertOrigin, createSlack } = require('./slack.cjs')

const interval = 15000
const historyInterval = 60000
/** How far back collection looks, when it starts, for conversations the person has not answered yet. */
const unansweredWindow = 7 * 86400000
const second = (ms) => (ms / 1000).toFixed(6)
// Messages a person wrote, as opposed to joins, bots and deletions.
const spoken = new Set([undefined, 'thread_broadcast', 'file_share', 'me_message'])
const stamp = (value) => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value)
/**
 * A one-to-one conversation has a D id; a group DM is marked is_mpim and has a C id (G in older workspaces).
 * Channels stay out.
 */
const direct = (channel) =>
  /^D[A-Z0-9]{1,32}$/.test(channel?.id) || (channel?.is_mpim === true && /^[CG][A-Z0-9]{1,32}$/.test(channel.id))
const check = (ok) => {
  if (!ok) throw new SlackError('invalid_response')
}

// Keep timestamps and links only. Every private message goes to the notification router, which
// finds the task that has its conversation.
function createDirectMessages({
  db,
  notifications,
  teamId,
  userId,
  userToken,
  verify,
  url,
  since,
  fetch: request = globalThis.fetch,
  now = Date.now,
}) {
  check(
    /^T[A-Z0-9]+$/.test(teamId) &&
      /^[UW][A-Z0-9]+$/.test(userId) &&
      /^https:\/\/[a-z0-9-]+\.slack\.com\/?$/i.test(url) &&
      Number.isSafeInteger(since) &&
      since > 0 &&
      !!notifications,
  )
  const owner = teamId + ':' + userId
  // Search remains active if either optional history reader lacks scopes.
  const readers = ['im', 'mpim'].map((privateType) =>
    createSlack({
      db,
      teamId,
      userId,
      userToken,
      url,
      channels: [],
      privateType,
      since,
      now,
      fetch: request,
      onMessage: (m) => notifications.deliver({ ...m, dm: true }),
    }),
  )
  const controller = new AbortController(),
    { signal } = controller
  let timer, inflight
  db.exec(`CREATE TABLE IF NOT EXISTS dm_sync(
    owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT)`)
  const previous = db.prepare('SELECT * FROM dm_sync WHERE owner=?').get(owner)
  let lastSync = previous?.since === since ? previous.synced : null
  let retryAt = previous?.retry ?? null,
    error = previous?.error ?? null
  const save = db.prepare('INSERT OR REPLACE INTO dm_sync VALUES(?,?,?,?,?)')
  // One look back per start of collection: first enable, re-enable (a new since) or an upgrade.
  db.exec(`CREATE TABLE IF NOT EXISTS dm_backfill(
    owner TEXT NOT NULL, since INTEGER NOT NULL, done INTEGER NOT NULL, PRIMARY KEY(owner,since))`)
  const backfilled = db.prepare('SELECT 1 FROM dm_backfill WHERE owner=? AND since=?')
  const markBackfilled = db.prepare('INSERT OR IGNORE INTO dm_backfill VALUES(?,?,?)')
  const call = async (method, fields) => {
    const data = await api(request, userToken, method, fields, signal)
    signal.throwIfAborted()
    assertOrigin(data, teamId, url, fields.channel)
    if (Array.isArray(data.messages))
      for (const m of data.messages) assertOrigin(m, teamId, url, fields.channel)
    return data
  }
  async function discover(high) {
    const lower = Math.max(since, (lastSync ?? since) - 3600000)
    for (let page = 1; ; page++) {
      const { messages } = await call('search.messages', {
        query: 'is:dm',
        sort: 'timestamp',
        sort_dir: 'desc',
        highlight: 'false',
        count: '100',
        page: String(page),
        team_id: teamId,
      })
      check(Array.isArray(messages?.matches))
      const { matches, pagination, paging, total } = messages
      const pages = pagination?.page_count ?? paging?.pages ?? Math.ceil((total ?? matches.length) / 100)
      check(Number.isSafeInteger(pages) && pages >= 0 && (pagination?.page ?? paging?.page ?? page) === page)
      for (const raw of matches) {
        const channel = raw.channel?.id
        if (!direct(raw.channel)) continue
        if (raw.subtype === 'message_deleted' || raw.subtype === 'tombstone') continue
        check(stamp(raw.ts))
        const created = Number(raw.ts) * 1000
        if (created < lower || created > high) continue
        assertOrigin(raw, teamId, url, channel)
        let root = raw.thread_ts
        if (!root && raw.permalink) {
          const link = new URL(raw.permalink)
          if (link.hostname.endsWith('.slack.com')) root = link.searchParams.get('thread_ts')
        }
        check(!root || (stamp(root) && root <= raw.ts))
        signal.throwIfAborted()
        await notifications.deliver({
          channel,
          ts: raw.ts,
          threadTs: root || raw.ts,
          user: raw.user,
          text: raw.text,
          dm: true,
          editedTs: raw.edited?.ts,
        })
      }
      if (page >= pages || (matches.length && matches.every((m) => Number(m.ts) * 1000 < lower))) return
      if (!matches.length || page >= 100) throw new SlackError('search_limit')
    }
  }

  /** Every message of a conversation or thread between two times, all pages. */
  async function read(method, fields) {
    const out = [],
      cursors = new Set()
    let cursor = ''
    for (let page = 0; page < 50; page++) {
      const data = await call(method, { ...fields, inclusive: 'true', limit: '200', ...(cursor && { cursor }) })
      check(Array.isArray(data.messages))
      out.push(...data.messages)
      cursor = data.response_metadata?.next_cursor || ''
      if (!cursor) return out
      if (cursors.has(cursor)) throw new SlackError('pagination_gap')
      cursors.add(cursor)
    }
    throw new SlackError('search_limit')
  }
  /** What others wrote after the person's own latest message: the part they have not answered. */
  function unanswered(messages, lower) {
    const said = messages
      // Slack includes a bot_id on replies sent by an app with the owner's user token.
      .filter((m) => stamp(m.ts) && m.user && (m.user === userId
        ? spoken.has(m.subtype) || m.subtype === 'bot_message' : !m.bot_id && spoken.has(m.subtype)))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    const last = said.findLastIndex((m) => m.user === userId)
    return said.slice(last + 1).filter((m) => Number(m.ts) * 1000 >= lower)
  }
  /**
   * Private messages that arrived before collection started and still wait for an answer. Search finds the
   * conversations and threads active in the window; their history tells which ones the person answered.
   */
  async function backfill(high) {
    const lower = high - unansweredWindow
    const active = new Map()
    for (let page = 1; ; page++) {
      const { messages } = await call('search.messages', {
        query: 'is:dm',
        sort: 'timestamp',
        sort_dir: 'desc',
        highlight: 'false',
        count: '100',
        page: String(page),
        team_id: teamId,
      })
      check(Array.isArray(messages?.matches))
      const { matches, pagination, paging, total } = messages
      const pages = pagination?.page_count ?? paging?.pages ?? Math.ceil((total ?? matches.length) / 100)
      for (const raw of matches) {
        const channel = raw.channel?.id
        if (!direct(raw.channel)) continue
        if (!stamp(raw.ts) || Number(raw.ts) * 1000 < lower) continue
        assertOrigin(raw, teamId, url, channel)
        let root = raw.thread_ts
        if (!root && raw.permalink) {
          const link = new URL(raw.permalink)
          if (link.hostname.endsWith('.slack.com')) root = link.searchParams.get('thread_ts')
        }
        if (!active.has(channel)) active.set(channel, new Set())
        if (stamp(root) && root < raw.ts) active.get(channel).add(root)
      }
      if (page >= pages || !matches.length || matches.every((m) => Number(m.ts) * 1000 < lower)) break
      if (page >= 100) throw new SlackError('search_limit')
    }
    const found = []
    for (const [channel, roots] of active) {
      signal.throwIfAborted()
      const history = await read('conversations.history', { channel, oldest: second(lower), latest: second(high) })
      const top = history.filter((m) => !m.thread_ts || m.thread_ts === m.ts)
      for (const m of top)
        if (m.reply_count && stamp(m.latest_reply) && Number(m.latest_reply) * 1000 >= lower) roots.add(m.ts)
      // A message the person answered in its own thread is answered too.
      const answered = new Set(top.filter((m) => m.reply_users?.includes(userId)).map((m) => m.ts))
      for (const root of roots) {
        const thread = (
          await read('conversations.replies', { channel, ts: root, oldest: second(lower), latest: second(high) })
        ).filter((m) => m.ts === root || m.thread_ts === root)
        if (thread.some((m) => m.ts !== root && m.user === userId)) answered.add(root)
        for (const m of unanswered(thread, lower))
          if (m.ts !== root) found.push({ channel, ts: m.ts, threadTs: root, user: m.user, text: m.text })
      }
      for (const m of unanswered(top, lower))
        if (!answered.has(m.ts)) found.push({ channel, ts: m.ts, threadTs: m.ts, user: m.user, text: m.text })
    }
    found.sort((a, b) => (a.ts < b.ts ? -1 : 1))
    // The same event keys as live reading, so what was already delivered is not delivered again.
    for (const m of found) {
      signal.throwIfAborted()
      await notifications.deliver({ ...m, dm: true, backfill: true })
    }
  }

  let nextHistory = 0
  async function sync() {
    const high = now()
    if (signal.aborted || retryAt > high) return
    try {
      if (verify) await verify()
      if (signal.aborted) return
      // Search often for new DMs. Keep the more expensive history repair pass at its normal cadence.
      const history = high >= nextHistory
      if (history) nextHistory = high + historyInterval
      await Promise.all([...(history ? readers.map((reader) => reader.poll()) : []), discover(high)])
      if (signal.aborted) return
      if (!backfilled.get(owner, since)) {
        await backfill(high)
        if (signal.aborted) return
        markBackfilled.run(owner, since, high)
      }
      // The round is read: each conversation's new messages go as one batch. A failure waits for the next round.
      await notifications.flush?.().catch(() => {})
      if (signal.aborted) return
      lastSync = high
      retryAt = error = null
    } catch (e) {
      if (signal.aborted) return
      error = e instanceof SlackError ? e.message : 'dm_sync_failed'
      retryAt = now() + (e instanceof SlackError ? e.delay : historyInterval)
    }
    save.run(owner, since, lastSync, retryAt, error)
  }
  function poll() {
    if (!inflight)
      inflight = sync().finally(() => {
        inflight = null
      })
    return inflight
  }
  function status() {
    const connected = !signal.aborted && !error && lastSync !== null && now() - lastSync < interval * 3
    const reads = readers.map((r) => r.status())
    // Each history reader's error: a Slack code such as missing_scope, or null. Unreadable conversations are listed apart.
    const history = reads.map((r) => r.error)
    const skipped = reads.flatMap((r) => r.skipped || [])
    return { connected, lastSync, error, retryAt, gap: !connected || history.some(Boolean), history, skipped }
  }
  function start() {
    if (timer || signal.aborted) return
    const read = () =>
      void poll().catch(() => {
        error = 'dm_sync_failed'
      })
    timer = setInterval(read, interval)
    timer.unref()
    read()
  }
  function stop() {
    readers.forEach((r) => r.stop())
    controller.abort()
    clearInterval(timer)
  }
  return { start, stop, poll, status, busy: () => !!inflight }
}
module.exports = { createDirectMessages, unansweredWindow }
