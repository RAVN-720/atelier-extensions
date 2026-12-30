'use strict'

// The provider owns the write. Only Outbox's existing badge and page reads can
// see all pending reviews and open the exact request in a trusted view.
const services = {
  'atelier-slack-triage':'Slack', 'atelier-asana-sync':'Asana', 'atelier-notion-sync':'Notion',
  'atelier-google-calendar':'Google 日曆', 'atelier-slides-sync':'Google 簡報',
  'atelier-github-pr':'GitHub', 'atelier-linear-tools':'Linear'
}
function summary({ request: { operation, body }, task }) {
  // Never serialize an operation payload, which can contain private fields.
  let words
  if (['chat.postMessage','chat.update','chat.scheduleMessage','chat.postEphemeral'].includes(operation)) words = body?.text
  if (['stories.create','stories.update'].includes(operation)) words = body?.data?.text ?? body?.text
  if (operation === 'comments.create' && Array.isArray(body?.rich_text)) {
    words = body.rich_text.map(part => part?.text?.content).join('')
  }
  return typeof words === 'string' && words.trim() ? words : task
}

exports.reviewNotices = function reviewNotices({ notifications, secrets }, clock = Date.now) {
  const record = 'inbox-service-approvals-v1'
  let state, dirty = false, pending = Promise.resolve()
  const deferred = new Map()
  // The badge, page, proposal commands and coordinator share one private
  // record and one writer. Keep unsaved changes through a failed vault read
  // or write. An idle delivery tick performs no I/O after the initial load.
  function update(change, mayWrite) {
    if (!notifications?.post) return
    pending = pending.then(async () => {
      // Another activation may have committed reviews since the last tick.
      // Rebase a new mutation on the current record, never an old snapshot.
      if (!state || (secrets && !dirty && (deferred.size || mayWrite?.()))) {
        state = await secrets?.read(record) ?? {}
      }
      if (deferred.size) {
        state = { ...state, drafts: { ...state.drafts, ...Object.fromEntries(deferred) } }
        deferred.clear()
        dirty = true
      }
      const patch = change?.()
      if (patch) {
        state = { ...state, ...patch }
        dirty = true
      }
      if (dirty) {
        await secrets?.write(record, state)
        dirty = false
      }
    }).catch(() => {})
    return pending
  }
  const DAY = 86400000
  // A provider that is starting lists nothing, so a missing request is only over once it has expired.
  const expired = (items, now) => Object.entries(state.seen ?? {}).filter(([key, at]) =>
    now - at >= DAY && !items.some(row => row.packageId + ':' + row.id === key)).map(([key]) => key)
  function observe(items) {
    const now = clock()
    // A draft can be deferred before the first service read.
    if (!Number.isFinite(state.since)) return { since:now, seen:{} }
    // Provider requests expire after 24 hours. Keep only identifiers and times.
    const seen = { ...state.seen }
    let changed = false
    for (const key of expired(items, now)) {
      // Only an administrator's read may settle. The next one tries again.
      try { notifications.settle?.({ memberId:'member_admin', kind:'operation', key }) } catch { continue }
      delete seen[key]
      changed = true
    }
    if (now < state.blockedUntil) return changed ? { seen } : undefined
    for (const row of items) {
      const { packageId, id, createdAt } = row
      const service = services[packageId], key = packageId + ':' + id
      if (!service || !Number.isFinite(createdAt) || createdAt <= state.since || seen[key]) continue
      try {
        notifications.post({
          memberId:'member_admin', kind:'operation', key, awaits:true,
          title:service + ' · ' + row.project + ' 的操作待核准',
          body:summary(row).slice(0,4096),
          target:{kind:'view',viewId:'atelier-outbox.panel',params:{packageId,requestId:id}}
        })
      } catch (error) {
        if (error?.code === 'rate_limited') return { seen, blockedUntil:now + 60000 }
        if (error?.code !== 'invalid_notification') continue
      }
      seen[key] = now
      changed = true
    }
    if (changed) return { seen }
  }
  return {
    observe: items => secrets && update(() => observe(items), () =>
      !Number.isFinite(state.since) || expired(items, clock()).length || (clock() >= (state.blockedUntil ?? 0) &&
        items.some(row => row.createdAt > state.since && !state.seen[row.packageId + ':' + row.id]))),
    defer({ id, revision, due }) {
      // Re-read the words and derive the key from the same revision at retry.
      deferred.set(id, { revision, due })
      return update()
    },
    flush: () => pending,
    retry(post, isClosed) {
      return update(() => {
        if (isClosed() || !state.drafts) return
        const now = clock()
        let drafts
        for (const [id, { revision, due }] of Object.entries(state.drafts)) {
          if (due > now) continue
          drafts ??= { ...state.drafts }
          const retry = post({ id, revision })
          if (retry) drafts[id] = { revision, due:retry.due }
          else delete drafts[id]
        }
        if (drafts) return { drafts }
      }, () => Object.values(state.drafts ?? {}).some(row => row.due <= clock()))
    }
  }
}
