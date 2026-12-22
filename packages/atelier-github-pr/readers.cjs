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
  const pulls = batch.map(({ owner, repo, number, repositoryId }, index) =>
    `p${index}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(repo)}){${repositoryId ? 'databaseId ' : ''}pullRequest(number:${number}){state isDraft merged mergeable mergeStateStatus${previewFields}}}`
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
  batch.forEach(({ url, repositoryId }, index) => {
    const key = `p${index}`
    if (!data) { reads.set(url, { error: failure }); return }
    if (errors.some(error => !error.path?.length || error.path[0] === key)) {
      reads.set(url, { error: 'graphql_error' })
      return
    }
    // With `repositoryId` a name that now belongs to another repository counts as not found.
    const pr = repositoryId && data[key]?.databaseId !== repositoryId ? null : data[key]?.pullRequest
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

const PULL_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/
const AUTHORED = 'author{login} viewerDidAuthor url body'
const eventsQuery = (owner, repo, number, repositoryId) => `query{rateLimit{remaining resetAt} repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(repo)}){${repositoryId ? 'databaseId ' : ''}pullRequest(number:${number}){
state mergedAt closedAt reviewRequests(first:20){nodes{requestedReviewer{... on User{login} ... on Team{name} ... on Bot{login}}}}
reviews(last:100){nodes{id state submittedAt ${AUTHORED}}}
comments(last:100){nodes{id publishedAt createdAt ${AUTHORED}}}
reviewThreads(first:100){nodes{id path line originalLine comments(last:50){nodes{id publishedAt createdAt replyTo{id} line originalLine ${AUTHORED}}}}}}}}`

/** Opaque to Atelier: the newest timestamp seen and the ids seen at that instant. */
function parseCursor(value) {
  try {
    const cursor = JSON.parse(value)
    if (typeof cursor?.at === 'string' && Array.isArray(cursor.ids)) return cursor
  } catch {}
  return { at: '', ids: [] }
}

const nodes = connection => Array.isArray(connection?.nodes) ? connection.nodes.filter(Boolean) : []
const authored = (node, kind, at, extra = {}) => ({
  id: node.id, kind, at, author: node.author?.login ?? null, byViewer: node.viewerDidAuthor === true,
  body: typeof node.body === 'string' ? node.body : '', url: node.url ?? null, ...extra
})

/** `published` leaves out the viewer's own unsubmitted review comments, which nobody else sees. */
function pullRequestEvents(pr, published) {
  const events = []
  // A review that only wraps inline comments says nothing of its own.
  for (const review of nodes(pr.reviews)) {
    if (review.submittedAt && (review.state !== 'COMMENTED' || review.body)) events.push(authored(review, 'review', review.submittedAt, { state: review.state }))
  }
  for (const comment of nodes(pr.comments)) events.push(authored(comment, 'comment', comment.publishedAt ?? comment.createdAt))
  for (const thread of nodes(pr.reviewThreads)) {
    for (const comment of nodes(thread.comments)) {
      // Draft review comments surface when the review is submitted, so publishedAt orders them.
      if (published && !comment.publishedAt) continue
      const at = comment.publishedAt ?? comment.createdAt
      if (at) events.push(authored(comment, 'review_comment', at, {
        path: thread.path ?? null, line: comment.line ?? comment.originalLine ?? thread.line ?? thread.originalLine ?? null,
        threadId: thread.id, replyTo: comment.replyTo?.id ?? null
      }))
    }
  }
  if (pr.mergedAt) events.push({ id: `merged:${pr.mergedAt}`, kind: 'merged', at: pr.mergedAt, author: null, byViewer: false, state: 'MERGED' })
  else if (pr.state === 'CLOSED' && pr.closedAt) events.push({ id: `closed:${pr.closedAt}`, kind: 'closed', at: pr.closedAt, author: null, byViewer: false, state: 'CLOSED' })
  return events.filter(event => typeof event.id === 'string' && typeof event.at === 'string')
    .sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
}

/** Feature `github-pr-events` v1: everything on one pull request after the cursor, oldest first. */
async function readEvents({ url, cursor, repositoryId, readGraphql, onRateLimit }) {
  const match = PULL_URL.exec(url)
  if (!match) throw new Error('invalid_target')
  const [, owner, repo, number] = match
  let payload
  try {
    const stdout = await readGraphql(eventsQuery(owner, repo, Number(number), repositoryId))
    if (/API rate limit exceeded/i.test(stdout)) throw new Error('rate_limited')
    payload = JSON.parse(stdout)
    // A refusal or a broken server answers with a bare message, which says nothing about the pull request.
    if (!payload?.data && !payload?.errors?.length) throw new Error(/rate limit|abuse detection/i.test(payload?.message) ? 'rate_limited' : 'gh_failed')
    if (payload.errors?.some(isRateLimited)) throw new Error('rate_limited')
  } catch (error) {
    if (error instanceof Error && (error.message === 'rate_limited' || /rate limit|HTTP (?:403|429)/i.test(String(error.stderr ?? error.message)))) {
      onRateLimit(null)
      throw new Error('rate_limited')
    }
    throw error
  }
  if (typeof payload.data?.rateLimit?.remaining === 'number') onRateLimit({ remaining: payload.data.rateLimit.remaining, resetAt: Date.parse(payload.data.rateLimit.resetAt) })
  const found = payload.data?.repository
  const pr = repositoryId && found?.databaseId !== repositoryId ? null : found?.pullRequest
  if (!pr) throw new Error(payload.errors?.length ? 'graphql_error' : 'not_found')
  const seen = parseCursor(cursor)
  // Only a project's connection reads with `repositoryId`. Its viewer is the person, not the account agents work with.
  const all = repositoryId ? pullRequestEvents(pr, true).map(event => ({ ...event, byViewer: false })) : pullRequestEvents(pr)
  const events = all.filter(event => event.at > seen.at || (event.at === seen.at && !seen.ids.includes(event.id)))
  const at = all.reduce((latest, event) => event.at > latest ? event.at : latest, seen.at)
  const ids = [...new Set([...(at === seen.at ? seen.ids : []), ...all.filter(event => event.at === at).map(event => event.id)])]
  const waitingOn = nodes(pr.reviewRequests).map(request => request.requestedReviewer?.login ?? request.requestedReviewer?.name).filter(name => typeof name === 'string')
  return { cursor: at ? JSON.stringify({ at, ids }) : null, events, waitingOn }
}

module.exports = { readPullRequests, readEvents, PULL_URL }
