'use strict'

const { createHash } = require('node:crypto')
const { api, SlackError, assertOrigin, createSlack } = require('./slack.cjs')
const { classify } = require('./triage.cjs')
const { dmPrompt } = require('./dm-prompt.cjs')

// Screen the surrounding burst in memory. Use a review-only key on any
// risk signal, even if the drafting agent later labels its answer low risk.
const sensitive =
  /[?？]|請假|假單|病假|生理假|特休|休假|不舒服|就醫|醫院|醫療|診斷|住院|頭暈|發燒|人事|薪資|轉帳|核准|批准|授權|合約|密碼|個資|保密|承諾|簽核|付款|(?:https?:\/\/)|\b(?:approval|approve|leave|pto|time off|sick|medical|health|hospital|salary|finance|hr|legal|payroll|password|confidential|security|payment|promise|permission)\b/iu
function needsReview(m) {
  return !!(
    m.edited ||
    m.files?.length ||
    m.attachments?.length ||
    !m.text ||
    sensitive.test(m.text.normalize('NFKC'))
  )
}
const interval = 60000
const stamp = (value) => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value)
const person = (m, self) =>
  /^[UW][A-Z0-9]+$/.test(m.user) &&
  m.user !== self &&
  m.user !== 'USLACKBOT' &&
  !m.bot_id &&
  !m.bot_profile &&
  !m.app_id &&
  (!m.subtype || m.subtype === 'file_share')
const check = (ok) => {
  if (!ok) throw new SlackError('invalid_response')
}

// Keep timestamps and links only. An unindexed reply must still cancel a pending wake.
function createDirectMessages({
  db,
  intake,
  queue,
  notifications,
  teamId,
  userId,
  userToken,
  verify,
  url,
  projectId,
  since,
  fetch: request = globalThis.fetch,
  now = Date.now,
}) {
  check(
    /^T[A-Z0-9]+$/.test(teamId) &&
      /^[UW][A-Z0-9]+$/.test(userId) &&
      /^https:\/\/[a-z0-9-]+\.slack\.com\/?$/i.test(url) &&
      Number.isSafeInteger(since) &&
      since > 0,
  )
  const owner = teamId + ':' + userId
  // Search remains active if either optional history reader lacks scopes.
  const readers = notifications
    ? ['im', 'mpim'].map((privateType) =>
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
    : []
  const controller = new AbortController(),
    { signal } = controller
  let timer, inflight
  db.exec(`CREATE TABLE IF NOT EXISTS dm_sync(
    owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT);
    CREATE TABLE IF NOT EXISTS dm_heads(
    owner TEXT NOT NULL, channel TEXT NOT NULL, ts TEXT NOT NULL, root TEXT NOT NULL,
    due INTEGER, project TEXT, PRIMARY KEY(owner,channel));
    CREATE TABLE IF NOT EXISTS dm_drafts(
    owner TEXT NOT NULL, id TEXT NOT NULL, task TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,id))`)
  if (!db.prepare('PRAGMA table_info(dm_heads)').all().some((c) => c.name === 'project'))
    db.exec('ALTER TABLE dm_heads ADD COLUMN project TEXT')
  const previous = db.prepare('SELECT * FROM dm_sync WHERE owner=?').get(owner)
  let lastSync = previous?.since === since ? previous.synced : null
  let retryAt = previous?.retry ?? null,
    error = previous?.error ?? null
  const save = db.prepare('INSERT OR REPLACE INTO dm_sync VALUES(?,?,?,?,?)')
  const offer = db.prepare(`INSERT INTO dm_heads(owner,channel,ts,root,due) VALUES(?,?,?,?,?)
    ON CONFLICT(owner,channel) DO UPDATE SET ts=excluded.ts, root=excluded.root, due=excluded.due, project=NULL
    WHERE excluded.ts>dm_heads.ts`)
  const pending = db.prepare(
    `SELECT * FROM dm_heads WHERE owner=? AND ts>=? AND due<=? ORDER BY due LIMIT 10`,
  )
  const finish = db.prepare('UPDATE dm_heads SET due=? WHERE owner=? AND channel=? AND ts=?')
  // Fixed before the task is opened: a retry after a project change must not open a second one.
  const claim = db.prepare('UPDATE dm_heads SET project=? WHERE owner=? AND channel=? AND ts=?')
  const receipt = db.prepare('INSERT OR REPLACE INTO dm_drafts VALUES(?,?,?,?)')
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
        if (notifications) {
          if (
            !/^D[A-Z0-9]{1,32}$/.test(channel) &&
            !(raw.channel?.is_mpim && /^G[A-Z0-9]{1,32}$/.test(channel))
          )
            continue
          if (raw.subtype === 'message_deleted' || raw.subtype === 'tombstone') continue
        } else if (!/^D[A-Z0-9]{1,32}$/.test(channel) || raw.channel.is_mpim || !person(raw, userId)) continue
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
        if (notifications) {
          signal.throwIfAborted()
          await notifications.deliver({
            channel,
            ts: raw.ts,
            threadTs: root || raw.ts,
            user: raw.user,
            dm: true,
            editedTs: raw.edited?.ts,
          })
        } else offer.run(owner, channel, raw.ts, root || raw.ts, Math.ceil(created) + interval)
      }
      if (page >= pages || (matches.length && matches.every((m) => Number(m.ts) * 1000 < lower))) return
      if (!matches.length || page >= 100) throw new SlackError('search_limit')
    }
  }

  // A later DM, or any later reply in this thread, supersedes the candidate.
  // Never infer freshness from a truncated or incomplete response.
  async function latest({ channel, ts, root }) {
    const bounds = { channel, oldest: ts, inclusive: 'true', limit: '15' }
    const history = await call('conversations.history', {
      ...bounds,
      oldest: (Number(ts) - 300).toFixed(6),
    })
    check(Array.isArray(history.messages) && history.messages.every((m) => stamp(m.ts)))
    if (history.messages.some((m) => m.ts > ts)) return
    const clipped = history.has_more || history.response_metadata?.next_cursor
    check(!clipped || (history.messages.length === 15 && history.messages.some((m) => m.ts < ts)))
    let manual = !!clipped || history.messages.some(needsReview)
    let source = history.messages.find((m) => m.ts === ts)
    if (root !== ts || source?.reply_count || source?.latest_reply) {
      const thread = await call('conversations.replies', { ...bounds, ts: root })
      check(
        Array.isArray(thread.messages) &&
          thread.messages.every((m) => stamp(m.ts) && (m.ts === root || m.thread_ts === root)),
      )
      if (thread.messages.some((m) => m.ts > ts)) return
      check(!thread.has_more && !thread.response_metadata?.next_cursor)
      manual ||= thread.messages.some(needsReview)
      source = thread.messages.find((m) => m.ts === ts)
    }
    if (source?.type === 'message' && person(source, userId) && (source.thread_ts || ts) === root)
      return { source, manual }
  }
  async function process(row) {
    const { channel, ts, root } = row
    const context = await latest(row)
    if (!context || signal.aborted) return null
    const { source, manual } = context
    if (source.edited) return null
    const tagged = queue.directTask(
      {
        teamId,
        channel,
        ts,
        threadTs: root,
        text: source.text,
        user: source.user,
      },
      userId,
    )
    if (!source.files?.length && classify(source.text || '') === 'ignore') return null
    if (tagged?.wait) return now() + interval
    if (tagged && (!tagged.taskId || tagged.reply)) return null
    const digest = createHash('sha256').update([owner, channel, ts].join(':')).digest('hex')
    const key = (manual ? 'slack-review-' : 'slack-dm-') + digest
    const link =
      url.replace(/\/$/, '') +
      '/archives/' +
      channel +
      '/p' +
      ts.replace('.', '') +
      (ts === root ? '' : '?thread_ts=' + root + '&cid=' + channel)
    const createdAt = Math.floor(Number(ts) * 1000)
    const title = 'Slack 私訊 · ' + new Date(createdAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
    const destination = tagged?.projectId || row.project || projectId
    if (!tagged) claim.run(destination, owner, channel, ts)
    const { taskId } =
      tagged ||
      (await intake.submit({
        projectId: destination,
        key: 'slack-dm-' + digest,
        title,
        notes: link,
        workflowId: null,
        external: null,
        taskId: null,
      }))
    if (signal.aborted) return
    const content = dmPrompt({
      url: link,
      key,
      channel,
      ts,
      threadTs: root,
      teamId,
      userId,
      taskId,
      projectId: destination,
    })
    await intake.notify({
      projectId: destination,
      taskId,
      key,
      content,
      proposalCommand: 'atelier-outbox.agent.propose',
      proposalTarget: link,
    })
    if (signal.aborted) return
    const reply = '已請 Agent 判斷是否需要擬稿'
    if (tagged) queue.noteDirectDraft(tagged, reply)
    else
      receipt.run(
        owner,
        key,
        taskId,
        JSON.stringify({
          id: key,
          kind: 'dm',
          routeKey: 'dm',
          channel,
          projectId: destination,
          taskId,
          title,
          url: link,
          createdAt,
          updatedAt: now(),
          revision: 1,
          state: 'linked',
          text: '',
          reply,
        }),
      )
    return null
  }
  async function sync() {
    const high = now()
    if (signal.aborted || retryAt > high) return
    try {
      if (verify) await verify()
      if (signal.aborted) return
      await Promise.all([...readers.map((reader) => reader.poll()), discover(high)])
      if (signal.aborted) return
      let failed
      for (const row of notifications ? [] : pending.all(owner, (since / 1000).toFixed(6), now())) {
        finish.run(now() + interval, owner, row.channel, row.ts)
        try {
          const due = await process(row)
          if (signal.aborted) return
          finish.run(due, owner, row.channel, row.ts)
        } catch (e) {
          if (signal.aborted) return
          // Auth and quota failures apply to every conversation. A deleted
          // thread or a reserved task receipt affects only its own channel.
          if (
            e instanceof SlackError &&
            !['channel_not_found', 'thread_not_found', 'not_in_channel', 'invalid_response'].includes(
              e.message,
            )
          )
            throw e
          failed = e
        }
      }
      lastSync = high
      if (failed) throw failed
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
