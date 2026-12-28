'use strict'

// Copied into both packages at build time. Each published package includes only its own API routes.
const { register } = require('./requests.cjs')
const { base, scope, routes } = require('./operations.cjs')
const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const operations = Object.entries(routes).map(([operation, [method, template, keys, body]]) => ({
  operation, method, path: Array.from(template.matchAll(/{(\w+)}/g), match => match[1]),
  query: [...keys.split(' ').filter(Boolean), 'fields'], ...(body && { body }),
}))
const byName = new Map(operations.map(operation => [operation.operation, operation]))

function prepare(input) {
  if (Object.keys(input).some(key => !['operation', 'account', 'key', 'path', 'query', 'body'].includes(key)))
    throw new Error('Unsupported Google request field')
  const { operation, path = {}, query = {}, body } = input
  const descriptor = byName.get(operation)
  if (!descriptor || !record(path) || !record(query)) throw new Error('Invalid Google operation or parameters')
  if (Object.keys(path).length !== descriptor.path.length || descriptor.path.some(key => {
    const value = path[key]
    return !Object.hasOwn(path, key) || typeof value !== 'string' || !value || value.length > 1024 || /^\.{1,2}$/.test(value) || /[\s%/\\?#\x00-\x1f]/.test(value)
  })) throw new Error('Invalid Google resource identifier')
  for (const [key, value] of Object.entries(query)) {
    const items = Array.isArray(value) ? value : [value]
    if (!descriptor.query.includes(key) || !items.length || items.some(v => !['string', 'number', 'boolean'].includes(typeof v)))
      throw new Error('Invalid Google query')
  }
  if (descriptor.body ? !record(body) : body !== undefined) throw new Error('Invalid Google request body')
  return { operation, path, query, ...(body && { body }) }
}

function googleService(context, linkedAccounts) {
  const { oauth, credentials } = context.workspace
  const controller = new AbortController()
  const invalid = message => { throw new context.commands.ValidationError(message) }
  const valid = (grant, account) => grant?.provider === 'google' && grant.account?.toLowerCase() === account.toLowerCase() &&
    grant.status !== 'reauth' && grant.scopes.includes(scope)
  function connections() {
    if (controller.signal.aborted) return []
    return linkedAccounts().flatMap(({ account, credential }) => {
      const item = credentials.describe(credential)
      if (!item?.available || (item.scope !== 'global' && !item.projectId) || !valid(oauth.connection(credential), account)) return []
      return [{ account, credential, projectId: item.projectId ?? null }]
    })
  }
  async function execute({ account, credential, projectId }, input, verify) {
    // Build from the reviewed payload and a package-owned origin. No generic URL, method or header overrides.
    const { operation, path, query, body } = prepare(input)
    const [method, template] = routes[operation]
    const url = new URL(base + template.replace(/{(\w+)}/g, (_, key) => encodeURIComponent(path[key])))
    for (const [key, value] of Object.entries(query))
      for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(v))
    let rejected
    for (;;) {
      const token = await oauth.accessToken(credential, { requiredScopes: [scope], ...(rejected && { rejected }) })
      if (!token?.token || !valid(token, account) || !connections().some(c => c.account === account && c.credential === credential && c.projectId === projectId))
        invalid('請重新連接 Google 帳號。')
      if (verify) await verify()
      const res = await fetch(url, {
        method, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        headers: { Authorization: 'Bearer ' + token.token, ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      })
      if (!res.ok) {
        await res.body?.cancel()
        if (res.status === 401 && !rejected) { rejected = token.token; continue }
        throw Object.assign(new Error('Google HTTP ' + res.status), { status: res.status })
      }
      const text = await res.text()
      if (text.includes(token.token)) throw new Error('Unexpected Google response')
      return text ? JSON.parse(text) : { ok: true }
    }
  }
  const stop = register(context, { connections, operations, prepare, execute, readPosts: ['freebusy.query'] })
  return {
    dispose() { controller.abort(); stop() },
    // A click can perform only the package-specific create action, never a task's arbitrary API request.
    async create(account, request) {
      if (!context.workspace.fromOwnView()) invalid('請從設定操作。')
      const connection = connections().find(c => c.account === account)
      if (!connection) invalid('請重新連接 Google 帳號。')
      try { return await execute(connection, request) }
      catch (error) {
        // The outcome of a timeout is unknown. Never retry a write automatically.
        if (error?.status >= 400 && error.status < 500) invalid('Google 拒絕了這項操作，請檢查帳號權限。')
        invalid('無法確認新增結果，請先到 Google 查看。')
      }
    },
  }
}

module.exports = { googleService }
