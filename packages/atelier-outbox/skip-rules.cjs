'use strict'

// The view supplies only a revision and the selected option. Resolve the provider and
// destination again for each click, and let that provider verify its own intake record.
function skipRules(services, queue, core) {
  const providers = () => services?.skipProviders?.() ?? []
  const call = (provider, request) => services.skipRules(provider, request)
  const unavailable = () => { throw new Error('找不到原始訊息，請重新確認略過範圍。') }

  function resolve(item, task) {
    if (item?.state !== 'pending') return
    const proof = task ? null : queue.proof(item.id)
    // A source-bound proposal must stay with its intake provider. Core and
    // legacy Asana drafts instead need the provider to prove the task link.
    if (proof && proof.target !== item.target) return
    const platform = task ? item.action.split('.')[0] : item.service?.toLowerCase()
    const fallback = { slack: 'atelier-slack-triage', github: 'atelier-github-pr', asana: 'atelier-asana-sync' }
    const provider = proof?.packageId ?? (Object.hasOwn(fallback, platform) && fallback[platform])
    if (!provider || (task && platform === 'slack' && item.action !== 'slack.post')) return
    const { projectId, taskId, target, createdAt } = item
    return { provider, source: { projectId, taskId, target, createdAt, ...(proof?.key && { key: proof.key }) } }
  }

  async function decorate(items, drafts) {
    const groups = new Map(providers().map(id => [id, []]))
    if (!groups.size) return
    for (const list of [items, drafts]) for (const item of list) {
      const ref = resolve(item, list === drafts)
      if (ref) groups.get(ref.provider)?.push({ item, source: ref.source })
    }
    await Promise.all([...groups].map(async ([provider, entries]) => {
      if (!entries.length) return
      try {
        const results = await call(provider, { op: 'options', sources: entries.map(e => e.source) })
        if (!Array.isArray(results) || results.length !== entries.length) return
        entries.forEach(({ item }, i) => {
          if (Array.isArray(results[i]) && results[i].length) item.skipOptions = results[i]
        })
      } catch { /* A provider outage must leave ordinary review and one-time skip available. */ }
    }))
  }

  async function dismiss(input, task = false) {
    const { id, revision, skipRule } = input
    const rows = task ? core.list() : queue.list().items
    const ref = resolve(rows.find(r => r.id === id && r.revision === revision), task)
    if (!ref || !providers().includes(ref.provider)) unavailable()
    const { provider, source } = ref
    const { kind, subject } = skipRule
    if (typeof kind !== 'string' || typeof subject !== 'string') unavailable()
    const saved = await call(provider, { op: 'add', source, kind, subject })
    if (!saved?.id || typeof saved.created !== 'boolean') unavailable()
    try {
      return task ? await core.decide({ action: 'dismiss', id, revision }) : queue.dismiss({ id, revision })
    } catch (error) {
      // A newer revision may have arrived during the provider call. Never undo a pre-existing rule.
      if (saved.created) {
        try { await call(provider, { op: 'remove', id: saved.id }) }
        catch { throw new Error('草稿略過失敗，請到「忽略規則」確認已新增的規則。') }
      }
      throw error
    }
  }

  async function list() {
    const rows = await Promise.all(providers().map(async provider => {
      const rules = await call(provider, { op: 'list' })
      return rules.map(rule => ({ ...rule, id: 'provider:' + provider + ':' + rule.id }))
    }))
    return [...rows.flat(), ...core.ignored()]
  }

  function remove(id) {
    const match = /^provider:([a-z0-9-]+):(.+)$/.exec(id)
    if (!match) return core.unignore({ id })
    if (!providers().includes(match[1])) unavailable()
    return call(match[1], { op: 'remove', id: match[2] })
  }

  return { decorate, dismiss, list, remove }
}

module.exports = { skipRules }
