'use strict'
const { randomUUID } = require('node:crypto')
const { createStore, ownerName, triggers } = require('./sync.cjs')

/**
 * A connection stored by 2.0.0 had one setting for the whole account. Gives it a rule for each owner of the
 * repositories it knew, or for each repository that was chosen. Every repository keeps its place, what waits for it
 * and the moments its switches count from. Runs in the caller's transaction, once: the result has `rules`.
 */
function migrate(db, { id, account, login, credential, kind, revision, ...old }) {
  const store = createStore(db, id), rows = store.repositories(), now = Date.now()
  const rule = (scope) => ({ id: randomUUID(), scope, projectId: old.projectId, workflowId: old.workflowId, enabled: old.enabled, triggers: old.triggers, bots: old.bots, revision: 1 })
  const owners = new Map(rows.map((r) => [ownerName(r.name), r.name.split('/')[0]]))
  const scopes = !old.projectId ? []
    // 2.0.0 did not store owner ids; the next reading of the account's list adds them.
    : old.all ? [...owners.values()].map((name) => ({ type: 'owner', id: null, name }))
    : old.repositories.map((n) => ({ type: 'repository', id: n, name: rows.find((r) => r.id === n)?.name ?? '#' + n }))
  const rules = scopes.map(rule)
  // Without a repository there is no owner to name yet; the first listing that has one makes the rules.
  const template = old.projectId && old.all && !rows.length && { projectId: old.projectId, workflowId: old.workflowId, enabled: old.enabled, triggers: old.triggers, bots: old.bots }
  if (rules.length) {
    if (old.enabled) {
      const on = [...triggers.filter((name) => old.triggers[name]), ...(old.bots ? ['bots'] : [])]
      db.prepare('UPDATE repositories SET switches=? WHERE connection=? AND since IS NOT NULL').run(JSON.stringify(Object.fromEntries(on.map((name) => [name, old.since[name] ?? 0]))), id)
    }
    db.prepare("UPDATE queue SET event=json_set(event,'$.projectId',?) WHERE connection=? AND event IS NOT NULL").run(old.projectId, id)
    if (store.get('blocked')) for (const { id } of rules) store.set('blocked:' + id, true)
  }
  // 2.0.0 gave up the person's own words like any other item.
  db.prepare("UPDATE queue SET failed=0, due=0 WHERE connection=? AND json_extract(item,'$.own') IS NOT NULL").run(id)
  store.set('blocked', null)
  store.set('listed', null)
  store.cover(rules, now)
  return { id, account, login, credential, kind, revision, rules, ...(template && { template }) }
}

module.exports = { migrate }
