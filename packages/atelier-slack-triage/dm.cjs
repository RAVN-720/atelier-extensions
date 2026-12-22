'use strict'

const { api, SlackError, assertOrigin, createSlack } = require('./slack.cjs')

const interval = 60000
const stamp = (value) => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value)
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
        if (!/^D[A-Z0-9]{1,32}$/.test(channel) && !(raw.channel?.is_mpim && /^G[A-Z0-9]{1,32}$/.test(channel)))
          continue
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
          dm: true,
          editedTs: raw.edited?.ts,
        })
      }
      if (page >= pages || (matches.length && matches.every((m) => Number(m.ts) * 1000 < lower))) return
      if (!matches.length || page >= 100) throw new SlackError('search_limit')
    }
  }

  async function sync() {
    const high = now()
    if (signal.aborted || retryAt > high) return
    try {
      if (verify) await verify()
      if (signal.aborted) return
      await Promise.all([...readers.map((reader) => reader.poll()), discover(high)])
      if (signal.aborted) return
      lastSync = high
      retryAt = error = null
    } catch (e) {
      if (signal.aborted) return
      error = e instanceof SlackError ? e.message : 'dm_sync_failed'
      retryAt = now() + (e instanceof SlackError ? e.delay : interval)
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
    const history = readers.map((r) => r.status().error)
    return { connected, lastSync, error, retryAt, gap: !connected || history.some(Boolean), history }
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
module.exports = { createDirectMessages }
