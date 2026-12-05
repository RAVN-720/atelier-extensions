import { createHash } from 'node:crypto'
import { resolveAssignee } from './linear-import.mjs'

const ISSUE_FIELDS = 'id identifier url title description priority team { id } assignee { id email } state { id } project { id } labels { nodes { id } }'

function text(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`)
  return value.trim()
}

function derivedId(teamId, origin, requestKey, version) {
  const bytes = createHash('sha1').update(JSON.stringify(['atelier-linear-create-v1', teamId, origin, requestKey])).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | (version << 4)
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * One stable UUID per finding and origin, including after an uncertain create.
 * Linear accepts only version-4-shaped ids, so the hash carries version 4 bits.
 */
export function linearIssueId(teamId, origin, requestKey) {
  return derivedId(teamId, origin, requestKey, 4)
}

/** The version-5-shaped id earlier helpers reserved; Linear rejected every one. */
export function legacyLinearIssueId(teamId, origin, requestKey) {
  return derivedId(teamId, origin, requestKey, 5)
}

function requestDigest(origin, requestKey, issueInput) {
  return createHash('sha256').update(JSON.stringify({ origin, requestKey, issueInput })).digest('hex')
}

function normalize(input) {
  const teamId = text(input?.teamId, 'teamId')
  const requestKey = text(input?.requestKey, 'requestKey')
  const taskId = input.taskId == null ? null : text(input.taskId, 'taskId')
  const conversationId = input.conversationId == null ? null : text(input.conversationId, 'conversationId')
  if (!!taskId === !!conversationId) throw new Error('Pass exactly one existing taskId or conversationId for this issue')
  const issue = { teamId, title: text(input.title, 'title'), description: input.description ?? '' }
  if (typeof issue.description !== 'string') throw new Error('description must be text')
  if (input.priority !== undefined) {
    if (!Number.isInteger(input.priority) || input.priority < 0 || input.priority > 4) throw new Error('priority must be an integer from 0 to 4')
    issue.priority = input.priority
  }
  if (input.stateId !== undefined) issue.stateId = text(input.stateId, 'stateId')
  if (input.linearProjectId !== undefined) issue.projectId = text(input.linearProjectId, 'linearProjectId')
  if (input.labelIds !== undefined) {
    if (!Array.isArray(input.labelIds)) throw new Error('labelIds must be an array')
    issue.labelIds = [...new Set(input.labelIds.map(id => text(id, 'labelId')))].sort()
  }
  return { taskId, conversationId, requestKey, issue }
}

const LIST_ITEM = /^\s*(?:[-+*]|\d+[.)])\s/

/**
 * Linear rewrites markdown on save: CRLF to LF, "-"/"+" bullets to "*", a
 * blank line before a list, no trailing spaces or newlines, and autolinks for
 * bare file names, domains and emails. Map both the
 * request and the readback to that stored form before comparing them.
 */
export function linearStoredMarkdown(value) {
  const lines = []
  for (const raw of String(value ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '').replace(/^(\s*)[-+*](\s)/, '$1*$2')
    const previous = lines.at(-1)
    if (LIST_ITEM.test(line) && previous && !LIST_ITEM.test(previous) && !/^\s/.test(previous)) lines.push('')
    lines.push(line)
  }
  // Linear also autolinks bare file names, domains and emails: "loop.py" is stored as "[loop.py](<http://loop.py>)".
  return lines.join('\n').replace(/\n+$/, '').replace(/\[([^\]\n]+)\]\(<(?:https?:\/\/|mailto:)([^>\s]+)>\)/g, (link, text, target) => text === target ? text : link)
    // It also stores literal markdown characters escaped: "propose_*" reads back as "propose\_\*".
    .replace(/\\([_*[\]`~])/g, '$1')
}

function verifyIssue(issue, expected, assignee) {
  if (!issue || issue.id !== expected.id || issue.team?.id !== expected.teamId ||
      issue.title !== expected.title || linearStoredMarkdown(issue.description) !== linearStoredMarkdown(expected.description) ||
      issue.assignee?.id !== assignee.id || issue.assignee?.email?.toLowerCase() !== assignee.email ||
      !issue.identifier || !issue.url?.startsWith('https://linear.app/')) {
    throw new Error('Linear issue readback does not match the reserved issue, team, content or assignee; reconcile this UUID before retrying')
  }
  if ((expected.priority !== undefined && issue.priority !== expected.priority) ||
      (expected.stateId && issue.state?.id !== expected.stateId) ||
      (expected.projectId && issue.project?.id !== expected.projectId) ||
      (expected.labelIds && expected.labelIds.some(id => !issue.labels?.nodes?.some(label => label.id === id)))) {
    throw new Error('Linear issue readback is missing requested fields; update the existing issue rather than creating another')
  }
}

/** Publish only after the daemon has durably reserved the issue's UUID. */
export async function createLinkedLinearIssue(input, { call, linear, assigneeEmail }) {
  if (typeof assigneeEmail !== 'string' || !assigneeEmail) throw new Error('assigneeEmail is required')
  const { taskId, conversationId, requestKey, issue: requested } = normalize(input)
  const capabilities = await call('external.capabilities', {})
  if (capabilities?.linearCreateReservation !== 1) throw new Error('This daemon does not support safe Linear issue reservations; update the daemon before creating an issue')
  const origin = taskId ? ['task', taskId] : ['chat', conversationId]
  const id = linearIssueId(requested.teamId, origin, requestKey)
  const legacyId = legacyLinearIssueId(requested.teamId, origin, requestKey)
  const owner = taskId
    ? await call('task.get', { id: taskId })
    : (await call('chat.conversations', {})).find(chat => chat.id === conversationId)
  if (!owner || owner.id !== (taskId ?? conversationId)) throw new Error('The originating task or conversation does not exist on this daemon')
  if (conversationId && owner.taskId) throw new Error('This conversation belongs to a task; pass its taskId instead')

  const links = await call('external.links', { source: 'linear', externalIds: [id, legacyId] })
  const previous = links.find(link => link.externalId === id)
  const legacy = links.find(link => link.externalId === legacyId)
  if (taskId && owner.externalLink?.source === 'linear' && owner.externalLink.key !== previous?.externalKey) {
    throw new Error('This task already has a Linear issue; use that issue. A separate finding needs its own task or conversation scope')
  }
  // An earlier helper reserved an id Linear rejects. A pending reservation of
  // this same request is retired when the new one is claimed; anything else
  // under that id is reconciled by hand, never recreated.
  const legacyState = legacy?.detail?.kind === 'linear-create' ? legacy.detail.state : null
  if (legacy && !(legacyState === 'pending' || (legacyState === 'superseded' && legacy.detail.supersededBy === id))) {
    throw new Error(`An earlier reservation ${legacyId} exists for this request and is not pending; reconcile it rather than creating another issue`)
  }
  if (legacyState === 'pending' && capabilities.linearCreateSupersede !== 1) {
    throw new Error('This daemon cannot retire the earlier reservation for this request; update the daemon before retrying')
  }

  const { users, team } = await linear(`query ResolveLinearCreateOwner($email: String!, $team: String!) {
    users(filter: { email: { eq: $email } }, first: 2) { nodes { id email name active } }
    team(id: $team) { id }
  }`, { email: assigneeEmail, team: requested.teamId })
  const assignee = resolveAssignee(users?.nodes?.filter(user => user.active !== false), assigneeEmail)
  if (team?.id !== requested.teamId) throw new Error('The requested Linear team could not be verified')
  const issueInput = { ...requested, id, assigneeId: assignee.id }
  const digest = requestDigest(origin, requestKey, issueInput)
  const detail = { kind: 'linear-create', state: 'pending', requestDigest: digest, requestKey, taskId, conversationId }
  const reservation = {
    source: 'linear', externalId: id, title: requested.title,
    outcome: 'skipped', taskId: null, conversationId: null,
    projectId: owner.projectId ?? null, workflowId: taskId ? owner.workflowId ?? null : null,
    detail
  }
  const supersedes = legacyState === 'pending'
    ? { externalId: legacyId, requestDigest: requestDigest(origin, requestKey, { ...requested, id: legacyId, assigneeId: assignee.id }) }
    : undefined
  if (supersedes && (legacy.detail.requestDigest !== supersedes.requestDigest ||
      legacy.detail.taskId !== taskId || legacy.detail.conversationId !== conversationId)) {
    throw new Error(`The earlier reservation ${legacyId} belongs to another request; no issue was created`)
  }
  const { link } = await call('external.recordLink', { ...reservation, ifAbsent: true, ...(supersedes ? { supersedes } : {}) })
  if (!link || link.source !== 'linear' || link.externalId !== id ||
      link.detail?.kind !== detail.kind || link.detail?.requestDigest !== digest ||
      link.detail?.taskId !== taskId || link.detail?.conversationId !== conversationId ||
      !['pending', 'created'].includes(link.detail?.state)) {
    throw new Error(`The reservation for ${id} belongs to another request; no issue was created`)
  }

  // The generated UUID is a safe literal and avoids depending on the server's
  // UUID filter scalar name. A failed read is never interpreted as absence.
  const read = async () => {
    const result = await linear(`query ReadReservedLinearIssue {
      issues(filter: { id: { eq: "${id}" } }, first: 2) { nodes { ${ISSUE_FIELDS} } }
    }`, {})
    const nodes = result?.issues?.nodes
    if (!Array.isArray(nodes) || nodes.length > 1) throw new Error('Could not read the reserved Linear issue')
    return nodes[0] ?? null
  }
  let saved = await read()
  if (!saved) {
    if (link.detail.state === 'created') throw new Error(`Previously published issue ${id} is missing; reconcile it rather than recreating it`)
    const result = await linear(`mutation CreateReservedLinearIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id } }
    }`, { input: issueInput })
    if (!result?.issueCreate?.success || result.issueCreate.issue?.id !== id) {
      throw new Error(`Linear did not confirm creation of ${id}; retain the reservation and rerun the same request to reconcile`)
    }
    saved = await read()
  }
  verifyIssue(saved, issueInput, assignee)
  const finalized = await call('external.recordLink', {
    ...reservation, externalKey: saved.identifier, url: saved.url, title: saved.title,
    outcome: taskId ? 'task' : 'chat', taskId, conversationId,
    detail: { ...detail, state: 'created' }
  })
  if (finalized?.link?.externalId !== id || finalized.link.taskId !== taskId ||
      finalized.link.conversationId !== conversationId || finalized.link.outcome !== (taskId ? 'task' : 'chat')) {
    throw new Error(`Issue ${id} exists but its origin binding was not confirmed; rerun the same request`)
  }
  return { id, identifier: saved.identifier, url: saved.url, assigneeEmail: assignee.email, taskId, conversationId }
}
