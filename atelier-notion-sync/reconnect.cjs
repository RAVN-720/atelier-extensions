'use strict'
const { createHash } = require('node:crypto')
const record = id => 'inbox-reconnect-v1-' + createHash('sha256').update(id).digest('hex')

// Observe only verified credentials. A connection already broken on upgrade has
// no successful generation to lose. A new success arms the next generation.
// Use private workspace records: the cloud store cannot create arbitrary tables.
function reconnect({ workspace, id }, viewId = id + '.settings') {
  const { notifications, secrets } = workspace
  const known = new Map()
  // Collapse overlapping checks while allowing another host's recovery to
  // become visible. Use the same one-minute delay after a host rate limit.
  function remember(key, field, healthy) {
    known.set(key, { ...known.get(key), [field]: { healthy, until: Date.now() + 60_000 } })
  }
  let writes = Promise.resolve()
  const run = action => {
    if (!notifications?.post) return
    // Concurrent readers can check the same token. A failed notice must never
    // change the result of a credential check or prevent a later write.
    writes = writes.then(action).catch(() => {})
    return writes
  }
  return {
    healthy(connectionId, field = 'account') {
      return run(async () => {
        const key = record(connectionId)
        const last = known.get(key)?.[field]
        if (last?.healthy && last.until > Date.now()) return
        const state = await secrets.read(key) || {}
        if (!state[field]?.healthy) {
          const episode = (state[field]?.episode || 0) + 1
          await secrets.write(key, { ...state, [field]: { healthy: true, episode } })
        }
        remember(key, field, true)
      })
    },
    failed(connectionId, field, { title, body }) {
      return run(async () => {
        const key = record(connectionId)
        const last = known.get(key)?.[field]
        if (last && !last.healthy && last.until > Date.now()) return
        const state = await secrets.read(key)
        if (state?.[field]?.healthy) {
          const { episode } = state[field]
          try {
            // Settings and grants are managed by the workspace administrator.
            notifications.post({
              memberId: 'member_admin', kind: 'reconnect', key: [key, field, episode].join(':'),
              title, body, target: { kind: 'view', viewId, params: { connectionId } }
            })
          } catch (e) {
            if (e?.code === 'rate_limited') {
              remember(key, field, false)
              return
            }
            if (e?.code !== 'invalid_notification') throw e
          }
          await secrets.write(key, { ...state, [field]: { healthy: false, episode } })
        }
        remember(key, field, false)
      })
    },
    remove(connectionId) {
      return run(() => {
        const key = record(connectionId)
        known.delete(key)
        secrets.remove(key)
      })
    }
  }
}
module.exports = { reconnect }
