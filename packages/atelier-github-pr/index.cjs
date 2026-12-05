const BATCH_SIZE = 20
const CONCURRENCY = 4
const PREVIEW_FIELDS = ' headRefOid commits(last:1){nodes{commit{oid status{contexts{context state description targetUrl}} deployments(first:10,orderBy:{field:CREATED_AT,direction:DESC}){nodes{environment createdAt latestStatus{state environmentUrl logUrl description}}}}}}'

function pullRequestState(pr) {
  if (pr.merged === true || pr.state === 'MERGED') return { state: 'merged', stateLabel: 'Merged' }
  if (pr.state === 'CLOSED') return { state: 'closed', stateLabel: 'Closed' }
  if (pr.state !== 'OPEN') return null
  if (pr.isDraft === true) return { state: 'draft', stateLabel: 'Draft' }
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return { state: 'conflict', stateLabel: 'Merge conflict' }
  return { state: 'open', stateLabel: 'Open' }
}

/** Preview destinations may be opened by the renderer and agents. */
function webUrl(value) {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}

const stateOf = value => typeof value === 'string' ? value.toUpperCase() : ''
const skipped = description => typeof description === 'string' && /^Skipped\b/i.test(description)

function previewEnvironments(commit, previewStatusKey) {
  const contexts = new Map()
  const deployments = new Map()
  for (const context of Array.isArray(commit.status?.contexts) ? commit.status.contexts : []) {
    if (!context || typeof context.context !== 'string') continue
    const key = previewStatusKey(context.context)
    if (key !== undefined && !contexts.has(key)) contexts.set(key, context)
  }
  // GitHub returns these in CREATED_AT DESC order. The first occurrence owns the environment.
  for (const deployment of Array.isArray(commit.deployments?.nodes) ? commit.deployments.nodes : []) {
    if (!deployment || typeof deployment.environment !== 'string') continue
    const match = /^Preview(?:\s+[–-]\s+(.+))?$/.exec(deployment.environment)
    if (match && !deployments.has(match[1] ?? '')) deployments.set(match[1] ?? '', deployment)
  }
  return [...new Set([...contexts.keys(), ...deployments.keys()])].sort().map(key => {
    const context = contexts.get(key)
    const deployment = deployments.get(key)?.latestStatus
    const ds = stateOf(deployment?.state)
    const cs = stateOf(context?.state)
    const url = webUrl(deployment?.environmentUrl)
    const logUrl = webUrl(context?.targetUrl) ?? webUrl(deployment?.logUrl)
    let state = 'not_deployed'
    if (ds === 'SUCCESS') state = url ? 'ready' : 'building'
    else if (['FAILURE', 'ERROR'].includes(ds) || ['FAILURE', 'ERROR'].includes(cs)) state = 'failed'
    else if ((ds === 'INACTIVE' && skipped(deployment?.description)) || (cs === 'SUCCESS' && skipped(context?.description))) state = 'skipped'
    else if (ds === 'IN_PROGRESS' || (cs === 'PENDING' && !deployments.has(key))) state = 'building'
    else if (['QUEUED', 'PENDING', 'WAITING'].includes(ds)) state = 'queued'
    else if (cs === 'SUCCESS' && !deployments.has(key)) state = 'building'
    return {
      key,
      environment: key ? `Preview – ${key}` : 'Preview',
      state,
      ...(state === 'ready' && url ? { url } : {}),
      ...(logUrl && ['building', 'queued', 'failed', 'ready'].includes(state) ? { logUrl } : {})
    }
  })
}

function batchQuery(batch, trackPreviews) {
  const previewFields = trackPreviews ? PREVIEW_FIELDS : ''
  const rateLimit = trackPreviews ? 'rateLimit{remaining resetAt} ' : ''
  const pulls = batch.map(({ owner, repo, number }, index) =>
    `p${index}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(repo)}){pullRequest(number:${number}){state isDraft merged mergeable mergeStateStatus${previewFields}}}`
  )
  return `query{${rateLimit}${pulls.join(' ')}}`
}

function isRateLimited(error) {
  return error.type === 'RATE_LIMITED' || error.extensions?.type === 'RATE_LIMITED' || /rate limit/i.test(error.message ?? '')
}

async function readBatch(batch, { trackPreviews, readGraphql, previewStatusKey, onRateLimit }, reads) {
  let data
  let errors = []
  let failure = 'gh_failed'
  try {
    const stdout = await readGraphql(batchQuery(batch, trackPreviews))
    if (/API rate limit exceeded/i.test(stdout)) throw new Error('rate_limited')
    const payload = JSON.parse(stdout)
    if (payload.errors?.some(isRateLimited)) throw new Error('rate_limited')
    errors = payload.errors ?? []
    data = payload.data
    if (trackPreviews && typeof data?.rateLimit?.remaining === 'number') {
      onRateLimit({ remaining: data.rateLimit.remaining, resetAt: Date.parse(data.rateLimit.resetAt) })
    }
  } catch (error) {
    if (error instanceof Error && (error.message === 'rate_limited' || /rate limit|HTTP (?:403|429)/i.test(String(error.stderr ?? error.message)))) {
      failure = 'rate_limited'
      onRateLimit(null)
    }
  }
  batch.forEach(({ url }, index) => {
    const key = `p${index}`
    if (!data) { reads.set(url, { error: failure }); return }
    if (errors.some(error => !error.path?.length || error.path[0] === key)) {
      reads.set(url, { error: 'graphql_error' })
      return
    }
    const pr = data[key]?.pullRequest
    const state = pr ? pullRequestState(pr) : null
    if (!state) { reads.set(url, { error: pr ? 'unknown_state' : 'not_found' }); return }
    const commit = pr.commits?.nodes?.[0]?.commit
    if (trackPreviews && typeof pr.headRefOid === 'string') {
      if (commit?.oid === pr.headRefOid) {
        state.headSha = pr.headRefOid
        state.previews = previewEnvironments(commit, previewStatusKey)
      } else {
        state.previewUnknown = true
      }
    }
    reads.set(url, state)
  })
}

async function readPullRequests(input) {
  const { targets } = input
  const batches = []
  for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
    batches.push(targets.slice(offset, offset + BATCH_SIZE))
  }
  const reads = new Map()
  let next = 0
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
    while (next < batches.length) await readBatch(batches[next++], input, reads)
  }))
  return reads
}

function activate(context) {
  context.pullRequests.registerStatusProvider('github', readPullRequests)
}

module.exports = { activate }
