'use strict'
const { assertOrigin } = require('./slack.cjs')

// Supplement Socket Mode with user-visible results. Search is affected by
// workspace filters and may group nearby matches. It is not an event log.
const stamp = (value) => typeof value === 'string' && /^\d{1,15}\.\d{1,6}$/.test(value)
const known = new Set([
  'not_authed',
  'invalid_auth',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'missing_scope',
  'ratelimited',
  'not_allowed_token_type',
  'invalid_query',
])
const interval = 60000
const overlap = 3600000

function createMentions({
  db,
  userToken,
  verify,
  url: workspace,
  teamId,
  userId,
  since,
  onMessage,
  participation = false,
  group = null,
  fetch: request = globalThis.fetch,
  now = Date.now,
}) {
  if (
    !/^T[A-Z0-9]+$/.test(teamId) ||
    !/^[UW][A-Z0-9]+$/.test(userId) ||
    (group !== null && !/^S[A-Z0-9]+$/.test(group)) ||
    !Number.isSafeInteger(since) ||
    since < 0 ||
    (typeof userToken !== 'function' && !/^[!-~]{1,8192}$/.test(userToken))
  )
    throw new Error('invalid_settings')
  const owner = teamId + ':' + userId + (participation ? ':own' : group ? ':' + group : '')
  // Search returns a group tag like a person's; events use the subteam form.
  const target = group || userId
  const match = new RegExp('<(?:@|!subteam\\^)' + target + '(?:[|][^<>]*)?>')
  const controller = new AbortController(),
    { signal } = controller
  let timer, inflight
  db.exec(`CREATE TABLE IF NOT EXISTS slack_mention_sync(
    owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT);
    CREATE TABLE IF NOT EXISTS slack_mention_seen(
    owner TEXT NOT NULL, channel TEXT NOT NULL, ts TEXT NOT NULL, revision TEXT NOT NULL,
    PRIMARY KEY(owner,channel,ts))`)
  const previous = db.prepare('SELECT * FROM slack_mention_sync WHERE owner=?').get(owner)
  let lastSync = previous?.since === since ? previous.synced : null
  let retryAt = previous?.retry ?? null,
    error = previous?.error ?? null
  const save = db.prepare('INSERT OR REPLACE INTO slack_mention_sync VALUES(?,?,?,?,?)')
  const find = db.prepare('SELECT revision FROM slack_mention_seen WHERE owner=? AND channel=? AND ts=?')
  const seen = db.prepare('INSERT OR REPLACE INTO slack_mention_seen VALUES(?,?,?,?)')
  const purge = db.prepare('DELETE FROM slack_mention_seen WHERE owner=? AND CAST(ts AS REAL) < ?')
  function status() {
    const connected = !signal.aborted && lastSync !== null && !error && now() - lastSync < 3 * interval
    return { connected, lastSync, error, gap: !connected, retryAt }
  }
  async function deliver(raw, lower) {
    const { text, ts, user = '', channel: info } = raw
    const channel = info?.id
    if (
      (participation ? user !== userId : user === userId || !match.test(text)) ||
      raw.subtype === 'message_deleted' ||
      raw.subtype === 'tombstone'
    )
      return
    if (!stamp(ts) || !/^[CGD][A-Z0-9]{1,32}$/.test(channel)) throw new Error()
    if (Number(ts) * 1000 < lower) return
    assertOrigin(raw, teamId, workspace, channel)
    const editedTs = stamp(raw.edited?.ts) ? raw.edited.ts : null
    const revision = editedTs || ts
    if (Number(find.get(owner, channel, ts)?.revision) >= Number(revision)) return
    let threadTs = raw.thread_ts
    if (!threadTs && raw.permalink) {
      const url = new URL(raw.permalink)
      if (url.hostname.endsWith('.slack.com')) threadTs = url.searchParams.get('thread_ts')
    }
    if (threadTs && !stamp(threadTs)) throw new Error()
    await onMessage({
      teamId,
      channel,
      ts,
      threadTs: threadTs || ts,
      user,
      text,
      bot: !!raw.bot_id || raw.subtype === 'bot_message' || !user,
      self: participation,
      deleted: false,
      manual: false,
      mention: !participation,
      ...(group && { group: true }),
      private: !!info.is_private || !!info.is_mpim || /^[GD]/.test(channel),
      // A group DM is one conversation, whatever its id.
      ...(info.is_mpim === true && { mpim: true }),
      editedTs,
      eventId: null,
      files: (raw.files || []).map((f) => ({ id: f.id, name: f.name || f.title || '' })),
    })
    if (!signal.aborted) seen.run(owner, channel, ts, revision)
  }
  async function sync() {
    const high = now()
    if (retryAt > high || signal.aborted) return
    const lower = Math.max(since, (lastSync ?? since) - overlap)
    let reason = 'sync_failed',
      delay = interval
    try {
      if (verify) await verify()
      if (signal.aborted) return
      // Order newest first and overlap successive reads to tolerate delayed
      // indexing and shifting pages. Advance only after all callbacks succeed.
      for (let page = 1; ; page++) {
        const url = new URL('https://slack.com/api/search.messages')
        url.search = new URLSearchParams({
          query: participation ? 'from:me' : '<@' + target + '>',
          sort: 'timestamp',
          sort_dir: 'desc',
          highlight: 'false',
          count: '100',
          page: String(page),
          team_id: teamId,
        }).toString()
        const response = await request(url.toString(), {
          method: 'GET',
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + (typeof userToken === 'function' ? userToken() : userToken) },
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        })
        if (signal.aborted) return
        if (response.status === 429) {
          reason = 'ratelimited'
          const seconds = Number(response.headers.get('Retry-After'))
          if (Number.isSafeInteger(seconds) && seconds > 0) delay = seconds * 1000
          throw new Error()
        }
        if (!response.ok) throw new Error()
        const result = await response.json()
        if (signal.aborted) return
        if (!result.ok) {
          if (known.has(result.error)) reason = result.error
          throw new Error()
        }
        assertOrigin(result, teamId, workspace)
        const { matches, pagination, paging, total } = result.messages
        if (!Array.isArray(matches)) throw new Error()
        const pages = pagination?.page_count ?? paging?.pages ?? Math.ceil((total ?? matches.length) / 100)
        if (!Number.isSafeInteger(pages) || pages < 0 || (pagination?.page ?? paging?.page ?? page) !== page)
          throw new Error()
        for (const raw of matches.reverse()) {
          await deliver(raw, lower)
          if (signal.aborted) return
        }
        if (page >= pages || (matches.length && matches.every((m) => Number(m.ts) * 1000 < lower))) break
        if (!matches.length || page >= 100) {
          reason = 'search_limit'
          throw new Error()
        }
      }
      purge.run(owner, (high - overlap) / 1000)
      save.run(owner, since, high, null, null)
      lastSync = high
      retryAt = error = null
    } catch {
      if (signal.aborted) return
      error = reason
      retryAt = now() + delay
      save.run(owner, since, lastSync, retryAt, error)
    }
  }
  function poll() {
    if (!inflight)
      inflight = sync().finally(() => {
        inflight = null
      })
    return inflight
  }
  function start() {
    if (timer || signal.aborted) return
    const read = () =>
      void poll().catch(() => {
        error = 'sync_failed'
      })
    timer = setInterval(read, interval)
    timer.unref()
    read()
  }
  function stop() {
    controller.abort()
    clearInterval(timer)
  }
  return { start, stop, poll, status }
}

module.exports = { createMentions }
