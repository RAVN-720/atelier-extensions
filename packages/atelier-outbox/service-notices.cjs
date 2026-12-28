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

exports.reviewNotices = function reviewNotices({ notifications, secrets }) {
  const record = 'inbox-service-approvals-v1'
  let state, blockedUntil = 0, pending = Promise.resolve()
  async function observe(items) {
    const now = Date.now()
    if (now < blockedUntil) return
    if (!state) {
      state = await secrets.read(record)
      if (!state) {
        const baseline = { since: now, seen: {} }
        await secrets.write(record, baseline)
        state = baseline
        return
      }
    }
    // Provider requests expire after 24 hours. Keep only identifiers and times.
    const seen = Object.fromEntries(Object.entries(state.seen).filter(([, at]) => now - at < 86400000))
    let changed = false
    for (const row of items) {
      const { packageId, id, createdAt } = row
      const service = services[packageId], key = packageId + ':' + id
      if (!service || !Number.isFinite(createdAt) || createdAt <= state.since || seen[key]) continue
      try {
        notifications.post({
          memberId:'member_admin', kind:'operation', key,
          title:service + ' · ' + row.project + ' 的操作待核准',
          body:summary(row).slice(0,4096),
          target:{kind:'view',viewId:'atelier-outbox.panel',params:{packageId,requestId:id}}
        })
      } catch (error) {
        if (error?.code === 'rate_limited') { blockedUntil = now + 60000; break }
        if (error?.code !== 'invalid_notification') continue
      }
      seen[key] = now
      changed = true
    }
    if (changed) {
      state = { since:state.since, seen }
      await secrets.write(record, state)
    }
  }
  return items => {
    if (!notifications?.post || !secrets) return
    // Simultaneous list and badge reads can contain identical requests.
    pending = pending.then(() => observe(items)).catch(() => {})
    return pending
  }
}
