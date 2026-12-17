import { CLOSED_STATUS_TYPES } from './linear-import.mjs'

const nonempty = value => typeof value === 'string' && value.length > 0 && value === value.trim()
const openStates = ['backlog', 'unstarted', 'started', 'triage']
const connectionFields = `nodes { id type issue { id identifier title state { type } } relatedIssue { id identifier title state { type } } }
  pageInfo { hasNextPage endCursor }`

// Verified against Linear's live schema: a blocks relation points from issue
// (the blocker) to relatedIssue (the dependent). Parent/related are not blocks.
const query = `query($id: String!, $outgoing: Boolean!, $incoming: Boolean!, $outgoingAfter: String, $incomingAfter: String) {
  issue(id: $id) { id identifier title state { type }
    relations(first: 100, after: $outgoingAfter) @include(if: $outgoing) { ${connectionFields} }
    inverseRelations(first: 100, after: $incomingAfter) @include(if: $incoming) { ${connectionFields} }
  }
}`

// Batch only the small first pages. Forward each real cursor to the existing
// exhaustive reader. Never treat missing aliases as an empty relation set.
async function firstPages(linear, ids) {
  const fields = ids.map((_, i) => `i${i}: issue(id: $id${i}) { id identifier title state { type }
    relations(first: 5) { ${connectionFields} }
    inverseRelations(first: 5) { ${connectionFields} }
  }`)
  const data = await linear(`query(${ids.map((_, i) => '$id' + i + ': String!').join(', ')}) { ${fields.join('\n')} }`,
    Object.fromEntries(ids.map((id, i) => ['id' + i, id])))
  return new Map(ids.map((id, i) => [id, { issue: data?.['i' + i] }]))
}

/** Fetch every page before publishing any authoritative dependency changes. */
export async function fetchLinearDependencies(linear, externalIds) {
  const dependencies = [], states = new Map()
  const remember = issue => {
    if (!nonempty(issue?.id) || ![...openStates, ...CLOSED_STATUS_TYPES].includes(issue.state?.type)) {
      throw new Error('Linear dependency issue has no verified identity/state')
    }
    const completed = CLOSED_STATUS_TYPES.includes(issue.state.type)
    if (states.has(issue.id) && states.get(issue.id).completed !== completed) throw new Error('Linear dependency state changed during the read; retry')
    states.set(issue.id, { externalId: issue.id, completed,
      ...(nonempty(issue.identifier) ? { externalKey: issue.identifier } : {}),
      ...(typeof issue.title === 'string' ? { title: issue.title } : {}) })
  }
  const ids = [...new Set(externalIds)]
  if (ids.some(id => !nonempty(id))) throw new Error('Linear dependency issue UUID is required')
  let batch = new Map()
  for (const [index, externalId] of ids.entries()) {
    if (index % 8 === 0 && ids.length - index >= 3) batch = await firstPages(linear, ids.slice(index, index + 8))
    const blockers = new Set(), cursors = { outgoing: null, incoming: null }
    const seen = { outgoing: new Set(), incoming: new Set() }
    let outgoing = true, incoming = true
    while (outgoing || incoming) {
      const data = batch.get(externalId) ?? await linear(query, { id: externalId, outgoing, incoming, outgoingAfter: cursors.outgoing, incomingAfter: cursors.incoming })
      batch.delete(externalId)
      const issue = data?.issue
      if (issue?.id !== externalId) throw new Error(`Linear dependency issue unavailable: ${externalId}`)
      remember(issue)
      for (const [direction, field, wanted] of [['outgoing', 'relations', outgoing], ['incoming', 'inverseRelations', incoming]]) {
        if (!wanted) continue
        const page = issue[field]
        if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') throw new Error('Incomplete Linear relation page')
        for (const relation of page.nodes) {
          if (relation.type !== 'blocks') continue
          remember(relation.issue); remember(relation.relatedIssue)
          if ((direction === 'incoming' ? relation.relatedIssue.id : relation.issue.id) !== externalId) {
            throw new Error('Linear relation direction does not match its issue')
          }
          if (relation.relatedIssue.id === externalId) blockers.add(relation.issue.id)
        }
        const more = page.pageInfo.hasNextPage
        const cursor = page.pageInfo.endCursor
        if (more && (!nonempty(cursor) || seen[direction].has(cursor))) throw new Error('Linear relation pagination did not advance')
        if (more) seen[direction].add(cursor)
        cursors[direction] = cursor
        if (direction === 'outgoing') outgoing = more
        else incoming = more
      }
    }
    dependencies.push({ externalId, blockerExternalIds: [...blockers].sort() })
  }
  return validateDependencySnapshot({ dependencies, externalStates: [...states.values()] }, externalIds)
}

/** Snapshot mode must distinguish a verified empty relation set from missing data. */
export function validateDependencySnapshot(value, externalIds) {
  if (!externalIds.length) return { dependencies: [], externalStates: [] }
  if (!Array.isArray(value?.dependencies) || !Array.isArray(value?.externalStates)) throw new Error('A complete dependencySnapshot is required; export Linear blocking relations and issue states')
  const states = new Map()
  for (const row of value.externalStates) {
    if (!nonempty(row?.externalId) || typeof row.completed !== 'boolean' || states.has(row.externalId)
      || (row.externalKey !== undefined && !nonempty(row.externalKey)) || (row.title !== undefined && typeof row.title !== 'string')) throw new Error('Invalid dependencySnapshot state')
    states.set(row.externalId, { externalId: row.externalId, completed: row.completed,
      ...(row.externalKey !== undefined ? { externalKey: row.externalKey } : {}), ...(row.title !== undefined ? { title: row.title } : {}) })
  }
  const rows = new Map()
  for (const row of value.dependencies) {
    if (!nonempty(row?.externalId) || rows.has(row.externalId) || !Array.isArray(row.blockerExternalIds)
      || row.blockerExternalIds.some(id => !nonempty(id) || id === row.externalId) || row.blockerExternalIds.length > 20) throw new Error('Invalid dependencySnapshot blockers (maximum 20 per issue)')
    if (![row.externalId, ...row.blockerExternalIds].every(id => states.has(id))) throw new Error('dependencySnapshot is missing an issue state')
    rows.set(row.externalId, { externalId: row.externalId, blockerExternalIds: [...new Set(row.blockerExternalIds)].sort() })
  }
  const ids = [...new Set(externalIds)]
  if (ids.some(id => !rows.has(id))) throw new Error('dependencySnapshot is missing a required issue; no partial synchronization is allowed')
  // Only scoped issues replace dependency sets. Endpoint states may include
  // their blockers, which need not be assigned to the importing account.
  const dependencies = ids.map(id => rows.get(id))
  const observed = new Set(dependencies.flatMap(row => [row.externalId, ...row.blockerExternalIds]))
  return { dependencies, externalStates: [...states].filter(([id]) => observed.has(id)).map(([, row]) => row) }
}

export async function syncLinearDependencies(call, daemon, snapshot) {
  // Do not split an authoritative batch: a later failed page/batch must not
  // silently publish a half-refreshed graph.
  if (snapshot.dependencies.length > 1000 || snapshot.externalStates.length > 1000) throw new Error('Linear dependency sync exceeds 1000 issues; narrow the import scope')
  if (!snapshot.dependencies.length) return null
  return call(daemon, 'external.syncDependencies', { source: 'linear', ...snapshot })
}
