import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore, migrateLegacy } from '../store.mjs'
import { normalizeRules } from '../rules.mjs'

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'asana-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('concurrent updates all land, and a failed update writes nothing', async t => {
  const store = createStore(await directory(t))
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.update(async state => { await null; state.ownership[String(i)] = { ruleId: 'r' } })))
  assert.equal(Object.keys((await store.read()).ownership).length, 20)
  await assert.rejects(store.update(state => { state.ownership = {}; throw new Error('stop') }), /stop/)
  assert.equal(Object.keys((await store.read()).ownership).length, 20)
})

test('the state file is private, and a shared or linked file is refused', async t => {
  const dir = await directory(t)
  const store = createStore(dir)
  await store.update(() => {})
  assert.equal((await stat(store.path)).mode & 0o777, 0o600)
  await chmod(store.path, 0o620)
  await assert.rejects(store.read(), /Invalid local Asana sync file/)
  await chmod(store.path, 0o600)
  const elsewhere = join(dir, 'elsewhere.json')
  await writeFile(elsewhere, await readFile(store.path), { mode: 0o600 })
  await rm(store.path)
  await symlink(elsewhere, store.path)
  await assert.rejects(store.read(), /Could not read/)
})

test('version 1 becomes one import-only rule that keeps the tasks it imported in its project', () => {
  const config = { enabled: true, atelierProjectId: 'atelier-a', credentialName: 'COURSE_ASANA_TOKEN', workspaceGid: '10',
    assigneeGid: '900', workflowId: 'wf-a', limit: 500 }
  const links = [
    { outcome: 'task', taskId: 't1', projectId: 'atelier-a', externalId: '1' },
    { outcome: 'task', taskId: 't2', projectId: 'atelier-b', externalId: '2' },
    { outcome: 'chat', projectId: 'atelier-a', externalId: '3' }
  ]
  const state = migrateLegacy(config, links)
  assert.deepEqual(state.rules.map(rule => [rule.enabled, rule.projectGid, rule.assigneeGids, rule.writeback, rule.limit, rule.workflowIds]), [[true, null, ['900'], false, 100, ['wf-a']]])
  for (const workflowId of [undefined, '', 'bad id']) {
    const unconfigured = migrateLegacy({ ...config, workflowId }, links)
    assert.deepEqual(unconfigured.rules, [{ ...state.rules[0], workflowIds: [] }])
    assert.deepEqual(unconfigured.ownership, state.ownership)
  }
  // The settings page reads the migrated rule in the same shape as a rule it saved.
  assert.deepEqual(normalizeRules(state.rules, state.accounts, state.rules), state.rules)
  assert.deepEqual(Object.keys(state.ownership), ['1'])
  assert.equal(state.accounts[0].credentialName, 'COURSE_ASANA_TOKEN')
  for (const broken of [{ credentialName: 'OTHER' }, { workspaceGid: 'w' }, { atelierProjectId: ' ' }]) {
    assert.deepEqual(migrateLegacy({ ...config, ...broken }, links).rules, [])
  }
})
