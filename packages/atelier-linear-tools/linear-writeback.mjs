#!/usr/bin/env node
/**
 * Mirror the progress of Linear-imported Atelier tasks back onto their issues.
 *
 * For every `external_links` row with source `linear` and a task, derive the
 * task's phase (started → review → done/canceled) and, when it advanced since
 * the last run, move the Linear issue to the matching state and post one short
 * status comment. The rules live in `lib/linear-writeback.mjs`.
 *
 * The last phase written per issue is kept in a state file, so a re-run is a
 * no-op. A saved comment UUID/body is reconciled after interruption, so retries
 * do not create another comment. Links created before `--since` are ignored, so enabling the
 * write-back never back-fills comments onto old imports.
 *
 * Usage:
 *   LINEAR_API_KEY=... atelier-linear-writeback --since 2026-10-27T00:00:00Z [--dry-run]
 *
 * Options:
 *   --daemon <url>   Atelier daemon (default $ATELIER_URL or http://127.0.0.1:8787)
 *   --since <iso>    Only links recorded at or after this time (required)
 *   --state <file>   Phase state file (default <dataDir>/linear-writeback-state.json)
 *   --dry-run        Print the plan; write nothing to Linear or the state file
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { callDaemon, linearGraphql } from './lib/io.mjs'
import { planWriteback } from './lib/linear-writeback.mjs'
import { applyWriteback, readAcceptanceComment } from './lib/linear-writeback-io.mjs'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = () => {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
      i += 1
      return next
    }
    if (flag === '--daemon') args.daemon = value()
    else if (flag === '--since') args.since = value()
    else if (flag === '--state') args.state = value()
    else if (flag === '--dry-run') args.dryRun = true
    else if (flag === '--help' || flag === '-h') args.help = true
    else throw new Error(`Unknown option ${flag}`)
  }
  return args
}

const ISSUE = `query($id: String!) {
  issue(id: $id) {
    id identifier title
    state { id name type }
    team { states { nodes { id name type } } }
  }
}`

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0])
    return
  }
  const since = Date.parse(args.since ?? '')
  if (!Number.isFinite(since)) throw new Error('--since <iso timestamp> is required')
  const daemon = (args.daemon ?? process.env.ATELIER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '')
  const statePath = args.state ?? join(process.env.ATELIER_DATA ?? join(homedir(), 'Library/Application Support/atelier'), 'linear-writeback-state.json')
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {}
  const save = () => {
    if (args.dryRun) return
    writeFileSync(`${statePath}.tmp`, JSON.stringify(state, null, 2))
    renameSync(`${statePath}.tmp`, statePath)
  }

  const links = (await callDaemon(daemon, 'external.links', { source: 'linear' }))
    .filter((link) => link.taskId && Number(link.createdAt) >= since)
  for (const link of links) {
    const prior = state[link.externalId]
    // No later phase can advance a settled journal entry. Pending intents still reconcile.
    if (!prior?.pending && ['done', 'canceled'].includes(prior?.phase)) continue
    const task = await callDaemon(daemon, 'task.get', { id: link.taskId })
    if (!task) continue
    const release = await callDaemon(daemon, 'releaseLifecycle.status', { taskId: link.taskId })
    if (release.owned && task.status === 'done') continue
    const flow = await callDaemon(daemon, 'task.workflowState', { taskId: link.taskId })
    const { issue } = await linearGraphql(ISSUE, { id: link.externalId })
    if (!issue) continue
    // An older writer could have prepared a review from a mention in prose.
    const resume = prior?.pending?.phase === 'review' ? null : prior?.pending
    const acceptanceCommentBody = task.status === 'done' && prior?.phase !== 'done' && !resume
      ? await readAcceptanceComment(linearGraphql, flow?.records ?? [], issue.id)
      : null
    const plan = resume ?? planWriteback({
      lastPhase: state[link.externalId]?.phase ?? null,
      task,
      records: flow?.records ?? [],
      issue: { ...issue, team: { states: issue.team?.states?.nodes ?? [] } },
      acceptanceCommentBody
    })
    if (!plan && !prior?.pending) continue
    if (plan) console.log(JSON.stringify({ issue: issue.identifier, phase: plan.phase, stateId: plan.stateId, dryRun: !!args.dryRun }))
    if (args.dryRun) continue
    await applyWriteback({ graphql: linearGraphql, state, key: link.externalId, issue, taskId: task.id, plan, save })
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
