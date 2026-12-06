const PR_URL = /^https:\/\/github\.com\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/pull\/[1-9][0-9]*$/i
const REPOSITORY = /^(?:github\.com\/)?([a-z0-9_.-]+)\/([a-z0-9_.-]+)$/i
const BASE_SHA = /^[a-f0-9]{7,40}$/i
const HEAD_SHA = /^[a-f0-9]{40}$/i
const PR_STATES = new Set(['OPEN', 'MERGED', 'CLOSED'])
const COMPARISON_STATES = new Set(['ahead', 'diverged', 'behind', 'identical'])
const FIELD = new Map([
  ['state', 'state'],
  ['url', 'url'],
  ['headSha', 'headRefOid'],
  ['mergeSha', 'mergeCommit'],
  ['baseBranch', 'baseRefName']
])

function match(value, pattern) {
  return typeof value === 'string' && value === value.trim() ? pattern.exec(value) : null
}

function repositoryParts(parsed) {
  if (!parsed) return null
  const parts = parsed.slice(1, 3)
  return parts.every(part => part !== '.' && part !== '..') ? parts : null
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function objectResponse(stdout, errorMessage) {
  try {
    const data = JSON.parse(stdout)
    if (isObject(data)) return data
  } catch { /* Provider output stays out of errors. */ }
  throw new Error(errorMessage)
}

async function readPullRequest({ url, fields, run }) {
  if (!repositoryParts(match(url, PR_URL))) throw new Error('Invalid GitHub pull request URL')
  if (!Array.isArray(fields) || !fields.includes('state') || new Set(fields).size !== fields.length
      || !fields.every(field => FIELD.has(field))) {
    throw new Error('Invalid GitHub pull request fields')
  }

  const selected = fields.map(field => [field, FIELD.get(field)])
  const stdout = await run(['pr', 'view', url, '--json', selected.map(([, name]) => name).join(',')])
  const errorMessage = 'Invalid GitHub pull request response'
  const data = objectResponse(stdout, errorMessage)
  if (!PR_STATES.has(data.state)) throw new Error(errorMessage)

  const result = { state: data.state }
  for (const [field, name] of selected) {
    if (field === 'state') continue
    let value = data[name]
    if (field === 'mergeSha' && value != null) {
      if (!isObject(value)) throw new Error(errorMessage)
      value = value.oid
    }
    if (value == null) continue
    if (typeof value !== 'string') throw new Error(errorMessage)
    result[field] = value
  }
  return result
}

async function compareCommits({ repository, baseSha, headSha, run }) {
  const parts = repositoryParts(match(repository, REPOSITORY))
  if (!parts) throw new Error('Invalid GitHub repository')
  if (!match(baseSha, BASE_SHA) || !match(headSha, HEAD_SHA)) throw new Error('Invalid GitHub comparison commit')

  const path = `repos/${parts.join('/')}/compare/${baseSha}...${headSha}`
  const stdout = await run(['api', path, '--jq', '{status: .status, ahead: .ahead_by}'])
  const errorMessage = 'Invalid GitHub comparison response'
  const data = objectResponse(stdout, errorMessage)
  if (!COMPARISON_STATES.has(data.status) || !Number.isSafeInteger(data.ahead) || data.ahead < 0) {
    throw new Error(errorMessage)
  }
  return { status: data.status, ahead: data.ahead }
}

function classifyCommandError(error) {
  const detail = String(error?.stderr ?? (error instanceof Error ? error.message : error))
  if (/HTTP 429|rate limit|secondary rate/i.test(detail)) {
    const retry = /retry-after:\s*(\d+)/i.exec(detail)
    return { kind: 'rate_limited', ...(retry ? { retryAfterMs: Number(retry[1]) * 1000 } : {}) }
  }
  if (/HTTP (401|403)|authentication|not logged|gh auth login/i.test(detail)) return { kind: 'unauthorized' }
}

function createEvidenceReader({ repository, run, cache, digest, invalid }) {
  const parts = repositoryParts(match(repository, REPOSITORY))
  if (!parts) throw invalid('GitHub repository 身分無效。')
  const api = async path => {
    // Keep all reads under the selected repository; never accept a remote URL or traversal.
    if (typeof path !== 'string' || path.startsWith('/') || path.includes('\\') || path.includes('#')
        || /(?:^|\/)\.\.(?:\/|$|\?)/.test(path) || /%2e|%2f|%5c|:|[\r\n]/i.test(path)) throw invalid('GitHub 部署證據路徑無效。')
    const stdout = await run(['api', `repos/${parts.join('/')}${path ? `/${path}` : ''}`])
    try { return JSON.parse(stdout) } catch { throw invalid('GitHub 部署證據回應格式錯誤。') }
  }
  const list = async path => {
    const first = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=1`)
    if (!Array.isArray(first)) throw invalid('GitHub 部署證據回應格式錯誤。')
    const head = digest(first)
    let cursor = cache.read(path)
    if (!cursor || cursor.head !== head) {
      cursor = { items: first, nextPage: 2, complete: first.length < 100, head }
      cache.write(path, cursor)
    }
    while (!cursor.complete) {
      const values = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${cursor.nextPage}`)
      if (!Array.isArray(values)) throw invalid('GitHub 部署證據回應格式錯誤。')
      cursor.items.push(...values)
      cursor.nextPage++
      cursor.complete = values.length < 100
      cache.write(path, cursor)
    }
    return cursor.items
  }
  return { api, list }
}

function activate(context) {
  context.publication.registerProvider('github', { readPullRequest, compareCommits, createEvidenceReader, classifyCommandError })
}

module.exports = { activate }
