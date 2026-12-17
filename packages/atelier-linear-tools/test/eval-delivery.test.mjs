import assert from 'node:assert/strict'
import { it } from 'node:test'
import { attachEvalEvidence, findEvalOwner } from '../lib/linear-import-attempts.mjs'
import { evalRuns } from '../lib/linear-import.mjs'

const org = 'aaaaaaaa-1111-2222-3333-aaaaaaaaaaaa'
const project = 'bbbbbbbb-1111-2222-3333-bbbbbbbbbbbb'
const run = 'cccccccc-1111-2222-3333-cccccccccccc'
const report = number => ({
  uuid: 'issue-' + number, id: 'TKT-' + number, title: '[online-eval] Low score ' + number,
  url: 'https://linear.app/acme/issue/TKT-' + number, team: 'Core', project: 'Product', assigneeId: 'person',
  description: 'Check ' + number + '\n[trace](<https://smith.langchain.com/o/' + org + '/projects/p/' + project +
    '/r/' + run + '?poll=true>)\n\nonline-eval signature: sig-123456789abc'
})
const first = report(1)
const second = report(2)
const owner = { id: 'owner', projectId: 'product', workflowId: 'flow', status: 'in_progress' }
const link = { taskId: owner.id, externalKey: first.id, outcome: 'task', projectId: owner.projectId }
const context = {
  issues: [first, second], links: new Map([[first.uuid, link]]),
  dependencies: [{ externalId: second.uuid, blockerExternalIds: [] }],
  getTask: async () => owner, guard: { allowedProjectIds: ['product'], allowedWorkflowIds: ['flow'] }
}
const find = (issue, changes) => findEvalOwner(issue, { ...context, ...changes })

it('follows canceled work to its live successor without reopening or changing the original link', async () => {
  const successor = { ...owner, id: 'successor' }
  const match = await find(second, { getTask: async id => id === owner.id
    ? { ...owner, status: 'canceled', closure: { followUpTaskId: successor.id } } : successor })
  assert.equal(match.owner, successor)
  assert.deepEqual(match.sources[0].overlap, [`o/${org}/projects/p/${project}/r/${run}`])
  const pages = new Map()
  const call = async (path, input) => {
    if (path === 'taskPage.list') return { pages: [...pages.values()] }
    if (path === 'taskPage.put') {
      assert.equal(pages.size, 0)
      assert.ok(input.markdown.includes(second.description))
      assert.ok(input.markdown.includes(second.url))
      assert.equal(input.taskId, successor.id)
      pages.set(input.key, input)
      return { ok: true }
    }
    if (path === 'taskPage.get') return pages.get(input.key)
    if (path === 'task.get') return successor
    assert.equal(path, 'external.recordLink')
    assert.equal(input.ifAbsent, true)
    assert.equal(input.outcome, 'skipped')
    assert.equal(input.taskId, null)
    assert.equal(input.detail.ownerTaskId, successor.id)
    return { link: input }
  }
  await attachEvalEvidence(second, match, call)
  await attachEvalEvidence(second, match, call)
  assert.equal(pages.size, 1)
  pages.values().next().value.markdown = 'An operator changed the evidence.'
  await assert.rejects(attachEvalEvidence(second, match, call), /verify the evaluation handoff/)
})

it('never coalesces by title, recurring symptom, partial URL, cross-scope evidence, or external dependency', async () => {
  for (const change of [
    { title: 'Unrelated feature' }, { reportSource: 'gleap' }, { assigneeId: 'someone-else' },
    { project: 'Other' }, { team: 'Other' }, { url: second.url.replace('acme', 'other') },
    ...[run, org, project, 'signature:', 'smith.langchain.com', 'projects/p'].map(value => ({
      description: second.description.replace(value, 'dddddddd-1111-2222-3333-dddddddddddd')
    }))
  ]) assert.equal(await find({ ...second, ...change }), null)
  assert.equal(evalRuns({ ...second, description: second.description.replace(run, run + 'a') }).size, 0)
  assert.equal(await find(second, { dependencies: [{ externalId: second.uuid, blockerExternalIds: [first.uuid] }] }), null)
  assert.equal(await find(second, { dependencies: [...context.dependencies, { externalId: first.uuid, blockerExternalIds: [second.uuid] }] }), null)
  for (const task of [null, { ...owner, status: 'done' }, { ...owner, projectId: 'another' }, { ...owner, workflowId: 'another' },
    { ...owner, status: 'canceled', closure: { followUpTaskId: owner.id } }]) {
    assert.equal(await find(second, { getTask: async () => task }), null)
  }
})

it('keeps ambiguous distinct owners separate and refuses an unverified handoff', async () => {
  const third = report(3)
  const links = new Map([...context.links, [third.uuid, { ...link, taskId: 'another', externalKey: third.id }]])
  assert.equal(await find(second, { issues: [...context.issues, third], links, getTask: async id => ({ ...owner, id }) }), null)
  const match = await find(second)
  for (const refusal of ['taskPage.put', 'taskPage.get', 'task.get', 'external.recordLink']) {
    let page
    await assert.rejects(attachEvalEvidence(second, match, async (path, input) => {
      if (path === 'taskPage.list') return { pages: [] }
      if (path === refusal) return {}
      if (path === 'taskPage.put') { page = input; return { ok: true } }
      if (path === 'taskPage.get') return page
      if (path === 'task.get') return owner
      assert.fail('unexpected claim')
    }), /handoff|owner/)
  }
})
