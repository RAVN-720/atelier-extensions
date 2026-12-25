// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { getUsageRanking } from '@atelier-main/usage-analytics'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { runWeight } from '../rust/host.mjs'
import { registerAnalytics } from './extension'

const directory = mkdtempSync(join(tmpdir(), 'atelier-usage-ranking-')), previous = process.env.ATELIER_DATA
const NOW = 1_800_000_000_000
const HOUR = 3_600_000
beforeAll(() => { process.env.ATELIER_DATA = directory; initDb(); registerAnalytics() })
afterAll(() => { resetExtensionsForTest(); getDb().$client.close(); if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous; rmSync(directory, { recursive: true, force: true }) })
beforeEach(() => {
  const db = getDb().$client
  db.exec('DELETE FROM owner_chats; DELETE FROM token_usage_events; DELETE FROM tasks; DELETE FROM conversations; DELETE FROM owners; DELETE FROM projects')
  db.prepare('INSERT INTO projects(id,name,created_at) VALUES(?,?,?)').run('p1', 'Atelier', 1)
  db.prepare('INSERT INTO tasks(id,title,status,priority,sort_order,project_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run('t1', 'Owner entry', 'done', 'none', 0, 'p1', 1, 1)
  db.prepare('INSERT INTO conversations(id,title,task_id,created_at,updated_at) VALUES(?,?,?,?,?)').run('c-task', 'Task chat', 't1', 1, 1)
  db.prepare('INSERT INTO conversations(id,title,created_at,updated_at) VALUES(?,?,?,?)').run('c1', 'Trip Discord', 1, 1)
})

let seq = 0
function usage(row: { source: string; sourceId: string; runtime: string; account?: string | null; input: number; cached: number | null; output: number; at?: number; label?: string; refId?: string }) {
  getDb().$client.prepare(`INSERT INTO token_usage_events(id,source,source_id,ref_id,runtime,account,input_tokens,cached_input_tokens,output_tokens,total_tokens,status,label,started_at,ended_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,'recorded',?,?,?,1,1)`).run(`u${++seq}`, row.source, row.sourceId, row.refId ?? `r${seq}`, row.runtime, row.account ?? null,
    row.input, row.cached, row.output, row.input + row.output, row.label ?? null, (row.at ?? NOW - HOUR) - 1000, row.at ?? NOW - HOUR)
}

it('weighs cache reads at a tenth and output by vendor', () => {
  expect(runWeight({ runtime: 'codex', inputTokens: 1000, cachedInputTokens: 900, outputTokens: 10 })).toEqual({ weight: 100 + 90 + 80, estimated: false })
  expect(runWeight({ runtime: 'claude', inputTokens: 1000, cachedInputTokens: 0, outputTokens: 10 }).weight).toBe(1050)
  expect(runWeight({ runtime: 'codex', inputTokens: 1000, cachedInputTokens: null, outputTokens: 0 }).estimated).toBe(true)
})

it('discounts cache reads so raw input does not dominate the rank', () => {
  usage({ source: 'chat', sourceId: 'c1', runtime: 'codex', account: 'codex2', input: 85_000_000, cached: 84_000_000, output: 130_000 })
  usage({ source: 'task', sourceId: 't1', runtime: 'codex', account: 'codex1', input: 3_000_000, cached: 0, output: 200_000 })
  const ranking = getUsageRanking({}, NOW)
  expect(ranking.entries.map(entry => entry.label)).toEqual(['Trip Discord', 'Owner entry'])
  expect(ranking.entries[0]).toMatchObject({ kind: 'chat', openable: true, accounts: ['codex2'], weightedTokens: 1_000_000 + 8_400_000 + 1_040_000 })
  expect(ranking.entries[1]).toMatchObject({ kind: 'task', detail: 'Atelier', weightedTokens: 4_600_000 })
})

it('folds a task chat into its task and groups automations by label', () => {
  usage({ source: 'task', sourceId: 't1', runtime: 'codex', account: 'codex1', input: 100, cached: 0, output: 0 })
  usage({ source: 'chat', sourceId: 'c-task', runtime: 'claude', account: 'claude', input: 200, cached: 0, output: 0 })
  usage({ source: 'unknown', sourceId: 'x1', runtime: 'codex', input: 50, cached: 0, output: 0, label: '側錄回覆草稿' })
  usage({ source: 'unknown', sourceId: 'x2', runtime: 'codex', input: 50, cached: 0, output: 0, label: '側錄回覆草稿' })
  const ranking = getUsageRanking({}, NOW)
  expect(ranking.entries).toHaveLength(2)
  expect(ranking.entries[0]).toMatchObject({ kind: 'task', id: 't1', runs: 2, accounts: ['codex1', 'claude'], weightedTokens: 300 })
  expect(ranking.entries[1]).toMatchObject({ kind: 'session', id: 'label:側錄回覆草稿', runs: 2, openable: false })
  expect(ranking.accounts).toEqual([
    { account: 'codex1', weightedTokens: 100, share: 25 },
    { account: 'claude', weightedTokens: 200, share: 50 },
    { account: 'unknown', weightedTokens: 100, share: 25 }
  ])
})

it('filters by account and window, and marks deleted work as not openable', () => {
  usage({ source: 'task', sourceId: 'gone', runtime: 'codex', account: 'codex2', input: 100, cached: null, output: 0 })
  usage({ source: 'task', sourceId: 't1', runtime: 'codex', account: 'codex1', input: 100, cached: 0, output: 0 })
  usage({ source: 'task', sourceId: 't1', runtime: 'codex', account: 'codex2', input: 999, cached: 0, output: 0, at: NOW - 3 * 86_400_000 })
  const codex2 = getUsageRanking({ account: 'codex2', days: 1 }, NOW)
  expect(codex2.entries).toHaveLength(1)
  expect(codex2.entries[0]).toMatchObject({ label: '已刪除的任務', openable: false, estimated: true, share: 100 })
  expect(getUsageRanking({ account: 'codex2', days: 7 }, NOW).totalWeightedTokens).toBe(1099)
})


it('attributes a second archived owner chat without relying on the legacy anchor', () => {
  const db = getDb().$client
  db.prepare("INSERT INTO owners (id, handle, name, conversation_id, created_at, updated_at) VALUES ('owner', 'owner', 'Coach', 'anchor', 1, 1)").run()
  db.prepare("INSERT INTO owner_chats (conversation_id, owner_id, created_at, archived_at) VALUES ('c1', 'owner', 1, 2)").run()
  usage({ source: 'chat', sourceId: 'c1', runtime: 'claude', input: 100, cached: 0, output: 0 })
  expect(getUsageRanking({}, NOW).entries[0]).toMatchObject({ kind: 'session', id: 'c1', label: '負責人：Coach', detail: '負責人對話' })
})

it('ranks usage of an account the report has not seen before', () => {
  const db = getDb().$client, CODEX3 = 'codex-0a1b2c3d'
  db.prepare(`INSERT INTO token_usage_events (id, source, source_id, ref_id, runtime, account, input_tokens, output_tokens, status, started_at, ended_at, created_at, updated_at)
    VALUES ('u', 'unknown', 'x', 'helper:x', 'codex', ?, 10, 10, 'recorded', ?, ?, ?, ?)`).run(CODEX3, NOW, NOW, NOW, NOW)
  const ranking = getUsageRanking({ account: CODEX3 }, NOW)
  expect(ranking.allAccounts!.map(entry => entry.account)).toEqual([CODEX3])
  expect(ranking.entries[0].allAccounts).toEqual([CODEX3])
  // Phones from before accounts have no name for it.
  expect(ranking.accounts).toEqual([{ account: 'unknown', weightedTokens: ranking.totalWeightedTokens, share: 100 }])
  expect(ranking.entries[0].accounts).toEqual([])
})

it('counts child usage under its recorded task without counting whole-session estimates again', () => {
  const base = { source: 'task', sourceId: 't1', runtime: 'codex', account: 'codex2', cached: 800, output: 10 }
  usage({ ...base, input: 1500, refId: 'subagent:codex-thread:child' })
  usage({ ...base, input: 1000, refId: 'subagent:codex-thread:grandchild' })
  usage({ ...base, input: 9000, refId: 'session:parent' })
  expect(getUsageRanking({}, NOW).entries[0]).toMatchObject({
    id: 't1', runs: 2, weightedTokens: (1500 - 800 + 80 + 80) + (1000 - 800 + 80 + 80), accounts: ['codex2']
  })
})

it('serves an empty ranking without losing history when analytics is unavailable', () => {
  usage({ source: 'chat', sourceId: 'c1', runtime: 'codex', input: 100, cached: 0, output: 0 })
  resetExtensionsForTest()
  try {
    expect(getUsageRanking({ days: 1 }, NOW)).toEqual({
      rangeStart: NOW - 86_400_000, rangeEnd: NOW, account: null,
      totalWeightedTokens: 0, accounts: [], allAccounts: [], entries: []
    })
  } finally { registerAnalytics() }
  expect(getUsageRanking({ days: 1 }, NOW).entries[0]).toMatchObject({ id: 'c1', weightedTokens: 100 })
})
