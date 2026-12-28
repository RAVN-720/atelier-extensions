'use strict'
const { randomUUID } = require('node:crypto')

// Rules are private to this package. Resolve the event again on write so a
// stale draft cannot supply its own author, destination, or display name.
function createSkipRules(context, service, resolve) {
  const { workspace, commands } = context
  const key = 'outbox-skip-v1'
  const check = (ok, message = '請重新確認訊息來源與略過範圍。') => {
    if (!ok) throw new commands.ValidationError(message)
  }
  let cache, loading, writes = Promise.resolve()
  async function read() {
    if (cache) return cache
    if (!workspace?.secrets?.read) return []
    loading ??= Promise.resolve(workspace.secrets.read(key)).then(value => {
      check(value == null || Array.isArray(value.rules))
      return cache = value?.rules ?? []
    }).finally(() => { loading = undefined })
    return loading
  }
  function belongs(rule, projectId, choice) {
    return rule.projectId === projectId && rule.kind === choice.kind && rule.subject === choice.subject
  }
  async function filter(projectId) {
    const rows = await read()
    return choices => choices.some(choice => rows.some(rule => belongs(rule, projectId, choice)))
  }
  async function options(source) {
    if (!source || ![source.projectId, source.taskId, source.target].every(x => typeof x === 'string' && x)) return []
    const choices = await resolve(source)
    return (choices ?? []).filter(c => [c.kind, c.subject, c.label].every(x => typeof x === 'string' && x.length))
  }
  const own = () => check(workspace?.fromOwnView?.(), '請從訊息匣操作。')
  async function change(input) {
    own()
    const rows = await read()
    let next, result
    if (input.op === 'remove') {
      next = rows.filter(rule => rule.id !== input.id)
      check(next.length < rows.length, '找不到這條略過規則，請重新整理。')
      result = { ok: true }
    } else {
      const choice = (await options(input.source)).find(c => c.kind === input.kind && c.subject === input.subject)
      check(choice)
      const { projectId } = input.source
      const existing = rows.find(rule => belongs(rule, projectId, choice))
      if (existing) return { id: existing.id, created: false }
      const { kind, subject, label, labelEn } = choice
      const id = randomUUID()
      next = [...rows, { id, projectId, kind, subject, label, ...(labelEn && { labelEn }) }]
      result = { id, created: true }
    }
    own()
    check(workspace.secrets?.write, '請更新 Atelier 後再設定略過規則。')
    await workspace.secrets.write(key, { rules: next })
    cache = next
    return result
  }
  commands.register(context.id + '.skipRules', async (input = {}) => {
    own()
    if (input.op === 'options') {
      check(Array.isArray(input.sources))
      return Promise.all(input.sources.map(source => options(source).catch(() => [])))
    }
    if (input.op === 'list') {
      const rows = await read()
      if (!rows.length) return []
      const projects = new Map(workspace.intake.projects().map(p => [p.id, p.name]))
      return rows.map(({ projectId, ...rule }) => ({ ...rule, project: projects.get(projectId) || projectId, service }))
    }
    check(input.op === 'add' || input.op === 'remove')
    const result = writes.then(() => change(input))
    writes = result.catch(() => {})
    return result
  })
  return { filter, matches: async (projectId, choices) => (await filter(projectId))(choices) }
}
module.exports = { createSkipRules }
