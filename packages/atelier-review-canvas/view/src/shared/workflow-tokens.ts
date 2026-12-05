/**
 * The dependency-token execution model, as pure rules.
 *
 * A workflow is executed by exactly one mechanism: completed **visits** emit
 * **tokens** through their outgoing edges, and a token that satisfies a node's
 * **join policy** is consumed to create the next visit. There is no second
 * engine, no gateway node type and no rule language — a guard is still an edge
 * label plus a condition field, and a join is still `all` or `any`.
 *
 * Everything here is deliberately free of I/O so the readiness rules can be
 * tested exhaustively without a database, and so the engine and the validator
 * answer identically.
 */

export type JoinPolicy = 'all' | 'any'

export const DEFAULT_JOIN_POLICY: JoinPolicy = 'all'

/** Normalise anything persisted or supplied by a caller into a join policy. */
export function normalizeJoinPolicy(value: unknown): JoinPolicy {
  return value === 'any' ? 'any' : DEFAULT_JOIN_POLICY
}

/** One durable signal waiting on an edge. */
export interface PendingToken {
  id: string
  edgeId: string
  toNodeId: string
  /** Activation round this signal belongs to. */
  round: number
  /**
   * The edge that carries it is guarded (labelled). A guard is a conditional
   * entry — a branch or a rework — not an ordinary dependency, so it activates
   * its target on its own rather than joining anything.
   */
  guarded: boolean
  createdAt: number
}

/** One activation of a node that already exists (running or historical). */
export interface VisitMarker {
  nodeId: string
  round: number
}

export interface JoinNode {
  id: string
  kind: 'start' | 'stage' | 'end'
  joinPolicy?: string | null
  name?: string
}

export type ActivationKind =
  /** A marker simply forwards: consume the tokens and emit onward, no visit. */
  | 'passthrough'
  /** Create a new visit of this node for this round. */
  | 'visit'
  /** Nothing to activate: these signals belong to a round already served. */
  | 'retire'

export interface Activation {
  kind: ActivationKind
  nodeId: string
  round: number
  /** Tokens consumed to build this activation. Never fire again. */
  consumedTokenIds: string[]
  /** Sibling signals of the same round the activation supersedes. */
  retiredTokenIds: string[]
}

export interface ActivationPlanInput {
  nodes: JoinNode[]
  /**
   * Ordinary dependencies of each node: the ids of its UNLABELED incoming
   * edges. Guarded entries are deliberately excluded — an `all` join that
   * waited for the rework edge of its own review loop could never be satisfied.
   */
  dependencyEdgeIds: Map<string, string[]>
  /** Signals still waiting, in any order. */
  pendingTokens: PendingToken[]
  /** Visits that already exist for this task. */
  visits: VisitMarker[]
}

function byArrival(a: PendingToken, b: PendingToken): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
}

/**
 * Which nodes can activate right now, given every signal currently waiting.
 *
 * At most one activation per node per call: the caller applies the plan (which
 * consumes tokens and may emit new ones) and asks again, so a chain of markers
 * or a fan-out resolves in successive, individually durable steps.
 */
export function planActivations(input: ActivationPlanInput): Activation[] {
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]))
  const byTarget = new Map<string, PendingToken[]>()
  for (const token of input.pendingTokens) {
    const list = byTarget.get(token.toNodeId) ?? []
    list.push(token)
    byTarget.set(token.toNodeId, list)
  }
  const roundsByNode = new Map<string, number[]>()
  for (const visit of input.visits) {
    const list = roundsByNode.get(visit.nodeId) ?? []
    list.push(visit.round)
    roundsByNode.set(visit.nodeId, list)
  }

  const out: Activation[] = []
  for (const [nodeId, unsorted] of byTarget) {
    const tokens = [...unsorted].sort(byArrival)
    const node = nodeById.get(nodeId)
    if (!node) {
      // The edge points at a node that no longer exists (an edited workflow).
      // Retiring the signal keeps the ticket moving; validation reports it.
      out.push({ kind: 'retire', nodeId, round: tokens[0].round, consumedTokenIds: [], retiredTokenIds: tokens.map((t) => t.id) })
      continue
    }
    if (node.kind === 'start') {
      out.push({
        kind: 'passthrough',
        nodeId,
        round: tokens[0].round,
        consumedTokenIds: tokens.map((t) => t.id),
        retiredTokenIds: []
      })
      continue
    }

    const existingRounds = roundsByNode.get(nodeId) ?? []
    // A guarded arrival is a branch or a rework: it opens its own activation
    // and joins nothing, so a review's `needs_changes` reopens the developer
    // stage even though that stage also has an ordinary dependency.
    const guarded = tokens.filter((token) => token.guarded)
    if (guarded.length > 0) {
      const first = guarded[0]
      // Every OTHER signal of the same round — guarded or ordinary — belongs to
      // the activation this guard is serving. Retiring only the guarded ones
      // left an ordinary sibling (a fan-out branch that reached the same node
      // in the same round) waiting; the next sweep would then see a satisfied
      // join and run the node a second time for one activation.
      const siblings = tokens.filter((token) => token.round === first.round && token.id !== first.id).map((t) => t.id)
      if (existingRounds.includes(first.round)) {
        out.push({ kind: 'retire', nodeId, round: first.round, consumedTokenIds: [], retiredTokenIds: [first.id, ...siblings] })
        continue
      }
      out.push({ kind: 'visit', nodeId, round: first.round, consumedTokenIds: [first.id], retiredTokenIds: siblings })
      continue
    }

    if (normalizeJoinPolicy(node.joinPolicy) === 'any') {
      const first = tokens[0]
      const siblings = tokens.filter((t) => t.round === first.round && t.id !== first.id).map((t) => t.id)
      if (existingRounds.includes(first.round)) {
        // A later ordinary upstream finished after this round already started.
        // Retiring is what stops it from duplicating the stage.
        out.push({
          kind: 'retire',
          nodeId,
          round: first.round,
          consumedTokenIds: [],
          retiredTokenIds: [first.id, ...siblings]
        })
        continue
      }
      out.push({
        kind: 'visit',
        nodeId,
        round: first.round,
        consumedTokenIds: [first.id],
        retiredTokenIds: siblings
      })
      continue
    }

    // `all`: one fresh token from EVERY ordinary dependency, or nothing.
    //
    // Dependencies are joined ACROSS rounds on purpose: a rework that re-runs
    // one branch must still join a sibling branch that needed no rework, and
    // that sibling's signal legitimately carries the older round. What must
    // never be joined is a SUPERSEDED signal — an older pending token on an
    // edge that has since delivered a newer one. Taking the earliest token per
    // edge did exactly that: the stage ran on a stale dependency and the fresh
    // token stayed on the wire to trigger a second, spurious run.
    const required = input.dependencyEdgeIds.get(nodeId) ?? []
    if (required.length === 0) continue
    const chosen: PendingToken[] = []
    const superseded: PendingToken[] = []
    for (const edgeId of required) {
      const onEdge = tokens.filter((token) => token.edgeId === edgeId)
      if (onEdge.length === 0) break
      const newest = onEdge.reduce((best, token) => (token.round > best.round ? token : best), onEdge[0])
      chosen.push(newest)
      for (const token of onEdge) if (token.id !== newest.id) superseded.push(token)
    }
    if (chosen.length !== required.length) continue
    const round = chosen.reduce((max, token) => Math.max(max, token.round), 1)
    const stale = superseded.map((token) => token.id)
    if (existingRounds.includes(round)) {
      // This round has already been served (typically by a guarded entry that
      // activated the node on its own). These are late signals for an
      // activation that exists, exactly like a late `any` sibling — retire
      // them. Inventing a higher round instead re-ran the stage for an
      // activation nobody asked for, mixing rounds while doing it.
      out.push({
        kind: 'retire',
        nodeId,
        round,
        consumedTokenIds: [],
        retiredTokenIds: [...chosen.map((token) => token.id), ...stale]
      })
      continue
    }
    out.push({
      kind: 'visit',
      nodeId,
      round,
      consumedTokenIds: chosen.map((token) => token.id),
      retiredTokenIds: stale
    })
  }
  return out.sort((a, b) => a.nodeId.localeCompare(b.nodeId))
}

/**
 * Which activation round a token emitted through this edge belongs to.
 *
 * Ordinary (unlabeled) dependencies stay in the round of the visit that
 * emitted them, so the siblings of a fan-out join each other instead of
 * re-opening the target. A **guarded** exit is a decision, and a decision
 * starts a fresh activation round for everything downstream of it: that is
 * what makes a review rejection reopen the developer stage as a new visit
 * while leaving every earlier record as history — even when the rework path
 * runs through stages that have never executed before.
 *
 * All guarded exits that fire together share one round, so a decision that
 * opens several branches at once produces siblings rather than rivals.
 */
export function tokenRound(args: {
  sourceRound: number
  guarded: boolean
  /** Highest round this task has reached, across its visits and its tokens. */
  maxRound: number
}): number {
  return args.guarded ? Math.max(args.maxRound, args.sourceRound) + 1 : args.sourceRound
}

export interface JoinProblemInput {
  nodes: JoinNode[]
  edges: Array<{ id: string; fromNodeId: string; toNodeId: string; label?: string | null }>
}

/**
 * Structural faults a dependency graph can carry.
 *
 * Deliberately narrow: an intentional guarded cycle (review → dev → review) is
 * legitimate and must never be reported, and neither is an honest fan-in. Only
 * a join that provably cannot be satisfied — a dependency that is unreachable
 * unless the join itself has already run — and an edge pointing at nothing are
 * called out.
 */
export function describeJoinProblems(input: JoinProblemInput): string[] {
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]))
  const problems: string[] = []
  const usable: JoinProblemInput['edges'] = []
  for (const edge of input.edges) {
    if (!nodeById.has(edge.toNodeId) || !nodeById.has(edge.fromNodeId)) {
      problems.push(`A transition points at a node that no longer exists (${edge.fromNodeId} → ${edge.toNodeId}).`)
      continue
    }
    usable.push(edge)
  }
  const start = input.nodes.find((node) => node.kind === 'start')
  if (!start) return problems

  /** Nodes reachable from the start marker without passing through `avoid`. */
  const reachable = (avoid: string): Set<string> => {
    const seen = new Set<string>()
    const queue = [start.id]
    while (queue.length > 0) {
      const id = queue.shift()!
      if (id === avoid || seen.has(id)) continue
      seen.add(id)
      for (const edge of usable) if (edge.fromNodeId === id) queue.push(edge.toNodeId)
    }
    return seen
  }

  for (const node of input.nodes) {
    if (normalizeJoinPolicy(node.joinPolicy) !== 'all') continue
    const deps = usable.filter((edge) => edge.toNodeId === node.id && !edge.label)
    if (deps.length < 2) continue
    const without = reachable(node.id)
    const impossible = deps.filter((edge) => !without.has(edge.fromNodeId))
    if (impossible.length === 0) continue
    const names = impossible.map((edge) => nodeById.get(edge.fromNodeId)?.name ?? edge.fromNodeId)
    problems.push(
      `"${node.name ?? node.id}" waits for ALL of its dependencies, but ${names.join(', ')} can only run after it — that join can never be satisfied. Use "Any dependency" or remove the dependency.`
    )
  }
  return problems
}
