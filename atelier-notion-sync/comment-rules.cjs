'use strict'
const { randomUUID } = require('node:crypto')
const { createSkipRules } = require('./source-skips.cjs')

// Rules keep their own checkpoints. Legacy accounts use the old account ID as
// their first rule ID, so the first read after upgrading resumes in place.
exports.commentRules = ({ context, service, parseSource, db, ws, invalid, controller, explain, release, open, sync, settings, clear, checkpoints, every = 5 * 60_000 }) => {
  const running = new Map(), statuses = new Map(), tried = new Map()
  const closed = () => controller.signal.aborted
  function decode(row) {
    if (!row) return null
    const c = JSON.parse(row.data)
    if (!c.rules) {
      const { projectId, workflowId, enabled, owned, personal, watchSince, scopeSince } = c
      c.rules = projectId ? [{ id: c.id, projectId, workflowId, enabled, owned, personal, watchSince, scopeSince }] : []
    }
    return c
  }
  const all = () => db.prepare('SELECT data FROM connections ORDER BY rowid').all().map(decode)
  const get = id => decode(typeof id === 'string' && db.prepare('SELECT data FROM connections WHERE id=?').get(id))
  function save(c) {
    const { workflowId, enabled, owned, personal, watchSince, scopeSince, ...account } = c
    db.prepare('INSERT INTO connections VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(c.id, JSON.stringify({ ...account, rules: c.rules ?? [] }))
  }
  // Never derive the author from the connected account, draft body or display name.
  // Keep a bounded receipt for each exact routed comment. An older draft without a
  // receipt can still offer document and discussion rules with current host proof.
  const skips = createSkipRules(context, service, async source => {
    const { projectId, key, target, taskId } = source
    const parsed = parseSource(key, target)
    if (!parsed || !projectId || !taskId) return []
    const accounts = all().filter(c => c.account === parsed.account && c.rules.some(r => r.projectId === projectId))
    if (!accounts.length) return []
    const matches = accounts.flatMap(c => (c.commentReceipts || []).filter(r => r.key === key && r.projectId === projectId))
    if (matches.length) {
      const [receipt] = matches
      if (matches.length !== 1 || receipt.taskId !== taskId) return []
      return choices(parsed, receipt.author, receipt.title)
    }
    return ws.intake.current?.({ projectId, key, target }) ? choices(parsed) : []
  })
  const clean = text => typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 90) : ''
  function choices({ id, discussion, kind, zh, en }, author, title) {
    const place = clean(title) || id
    const selection = [
      { kind, subject: id, label: zh + ' · ' + place, labelEn: en + ' · ' + place },
      { kind: 'thread', subject: id + ':' + discussion, label: '這串留言 · ' + place + ' · ' + discussion,
        labelEn: 'This discussion · ' + place + ' · ' + discussion },
    ]
    if (!author?.id) return selection
    const who = clean(author.name) || author.id
    return [
      { kind: 'sender', subject: author.id, label: '使用者 ' + who, labelEn: 'User ' + who },
      selection[0],
      { kind: kind + 'Sender', subject: id + ':' + author.id,
        label: zh + '「' + place + '」中的 ' + who, labelEn: who + ' in ' + en + ' “' + place + '”' },
      selection[1],
    ]
  }
  const routeFor = account => async (event, author, title) => {
    const { projectId, key, target } = event
    const parsed = parseSource(key, target)
    if (parsed && await skips.matches(projectId, choices(parsed, author, title))) return false
    const result = await ws.intake.route(event)
    if (parsed && result.taskId && !closed()) {
      const latest = get(account.id)
      if (latest && latest.account === parsed.account) {
        const prior = (latest.commentReceipts || []).filter(r => r.key !== key || r.projectId !== projectId)
        prior.push({ key, projectId, taskId: result.taskId, title: clean(title),
          ...(author?.id && { author: { id: author.id, name: clean(author.name) } }) })
        save({ ...latest, commentReceipts: prior.slice(-256) })
      }
    }
    return result.action !== 'duplicate'
  }
  const active = c => c?.rules?.filter(r => r.enabled) || []
  function settle(before) {
    const rows = all()
    const needed = new Set(rows.flatMap(active).map(r => r.projectId))
    for (const project of new Set(active(before).map(r => r.projectId)))
      if (!needed.has(project)) ws.intake.authorize(project, false)
    if (!rows.some(c => c.credential === before.credential)) release(before.credential)
  }

  // A delivery and a rule edit cannot pass each other. Never hold the queue
  // during discovery or while waiting for a provider's network response.
  let turn = Promise.resolve()
  const inTurn = work => {
    const next = turn.then(work)
    turn = next.catch(() => {})
    return next
  }

  // The host restarts many times a day. The last completed round is stored with
  // its account, so a restart neither repeats it nor postpones the next one.
  function remember(id, rule, status) {
    const c = get(id), last = {}
    for (const r of c.rules) {
      const kept = r.id === rule ? status : c.last?.[r.id]
      if (kept) last[r.id] = kept
    }
    save({ ...c, last })
    if (status) statuses.set(rule, status)
  }

  // Run one client per account, including its rate limiter, across selected
  // rules. Edits cancel stale work and queue a fresh pass for that account.
  async function drain(id, job) {
    while (!closed() && job.pending.size) {
      const account = get(id)
      const rules = active(account).filter(r => job.pending.has(r.id))
      job.pending.clear()
      if (!rules.length) continue
      job.current = new Set(rules.map(r => r.id))
      const alive = () => !closed() && get(id)?.revision === account.revision
      const client = open(account)
      for (const rule of rules) {
        if (!alive()) break
        try {
          const api = await client
          if (!alive()) break
          const result = await sync({ account, rule, client: api, alive, deliver: inTurn, route: routeFor(account) })
          if (alive()) remember(id, rule.id, { ...result, at: Date.now() })
        } catch (e) {
          if (alive()) {
            const previous = statuses.get(rule.id) ?? get(id).last?.[rule.id]
            remember(id, rule.id)
            statuses.set(rule.id, { ...previous, ...explain(e) })
          }
        }
        job.current.delete(rule.id)
      }
    }
  }
  function run(id, rule, restart = false) {
    const ids = active(get(id)).map(r => r.id).filter(key => rule === undefined || key === rule)
    if (!ids.length) return
    if (rule === undefined) tried.set(id, Date.now())
    const existing = running.get(id)
    if (existing) {
      for (const key of ids) if (restart || !existing.current.has(key)) existing.pending.add(key)
      return
    }
    const job = { current: new Set(), pending: new Set(ids) }
    running.set(id, job)
    void drain(id, job).finally(() => {
      running.delete(id)
      if (closed()) {
        if (!running.size) db.close()
      } else if (job.pending.size) run(id)
    })
  }
  let timer
  /** Runs the accounts whose round is due, then waits for the next one. */
  function runDue() {
    clearTimeout(timer)
    if (closed()) return
    const now = Date.now()
    let wait = every
    for (const c of all()) {
      const rules = active(c)
      if (!rules.length) continue
      const done = Math.min(...rules.map(r => c.last?.[r.id]?.at ?? 0))
      const since = now - Math.max(done, tried.get(c.id) ?? 0)
      // A clock set back must not postpone the round.
      if (since < 0 || since >= every) run(c.id)
      else wait = Math.min(wait, every - since)
    }
    timer = setTimeout(runDue, Math.max(wait, 1000))
    timer.unref?.()
  }
  function dispose() {
    clearTimeout(timer)
    controller.abort()
    if (!running.size) db.close()
  }

  function summary(c) {
    const job = running.get(c.id)
    const rules = c.rules.map(({ watchSince, scopeSince, ...r }) => ({
      ...r, status: statuses.get(r.id) ?? c.last?.[r.id] ?? null, busy: !!r.enabled && !!(job?.current.has(r.id) || job?.pending.has(r.id)),
    }))
    const first = rules[0]
    return {
      id: c.id, projectId: first?.projectId ?? c.projectId, workflowId: first?.workflowId ?? null,
      owned: !!first?.owned, personal: !!first?.personal, enabled: rules.some(r => r.enabled), rules,
      status: rules.find(r => r.status?.error)?.status ?? first?.status ?? null, busy: !!job,
    }
  }

  function connect(next, previous) {
    save(next)
    if (previous) {
      for (const r of previous.rules) statuses.delete(r.id)
      settle(previous)
      run(next.id, undefined, true)
    }
  }
  const commands = {
    configure(input) {
      return inTurn(() => {
        const { id, rule, enabled } = input
        const before = !closed() && get(id)
        if (!before) invalid('請重新整理設定。')
        // Legacy clients only know the original, account-wide rule.
        const old = rule === undefined ? before.rules[0] : before.rules.find(r => r.id === rule)
        if (rule === undefined && old && (before.rules.length !== 1 || old.id !== id || old.fileId || old.pageId))
          invalid('請重新整理設定。')
        if (rule != null && !old) invalid('請重新整理設定。')
        const rules = before.rules.slice()
        if (input.remove === true) {
          if (!old || !rule) invalid('請重新整理設定。')
          rules.splice(rules.indexOf(old), 1)
        } else {
          if (typeof enabled !== 'boolean') invalid('請重新整理設定。')
          const key = old?.id ?? (rule === undefined ? id : randomUUID())
          const label = input.label ?? old?.label ?? ''
          if (typeof label !== 'string' || label.length > 120) invalid('請重新整理設定。')
          let next
          if (!enabled && old && !input.projectId) next = { ...old, enabled }
          else {
            const project = ws.intake.projects().find(p => p.id === input.projectId)
            if (!project) invalid('請選擇專案。')
            const other = rules.filter(r => r.id !== key)
            next = { id: key, projectId: project.id, enabled, label: label.trim(), ...settings({ input, old, other, project }) }
            if (enabled) ws.intake.authorize(project.id, true)
          }
          if (old) rules[rules.indexOf(old)] = next
          else rules.push(next)
        }
        // Change read positions with the rule, after all validation and grants.
        db.exec('BEGIN IMMEDIATE')
        try {
          save({ ...before, rules, configured: true, revision: before.revision + 1 })
          checkpoints?.(before.rules, rules)
          if (input.remove === true) clear(rule)
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
        if (old) statuses.delete(old.id)
        settle(before)
        run(id, undefined, true)
      })
    },
    disconnect({ id }) {
      return inTurn(() => {
        const previous = !closed() && get(id)
        if (!previous) return
        db.prepare('DELETE FROM connections WHERE id=?').run(id)
        for (const rule of previous.rules) {
          statuses.delete(rule.id)
          clear(rule.id)
        }
        clear(id, true)
        settle(previous)
      })
    },
    sync({ id, rule }) {
      if (rule !== undefined && !get(id)?.rules.some(r => r.id === rule)) invalid('請重新整理設定。')
      run(id, rule)
    },
  }
  return { all, read: get, summary, settle, connect, runDue, dispose, commands }
}
