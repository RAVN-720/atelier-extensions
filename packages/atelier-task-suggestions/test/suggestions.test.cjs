const assert = require('node:assert/strict')
const { test } = require('node:test')
const { suggest } = require('../dist/index.cjs')

test('uses screenshot context, respects the selected project and asks only about plausible deadlines', async () => {
  const image = { name: 'fixture.png', dataBase64: 'fixture' }
  const result = await suggest({ text: '', image, today: '2026-09-30', projectId: 'trip' }, {
    async recognize(images) {
      assert.deepEqual(images, [image])
      return '--- image ---\n修復行程頁\nTrip 旅程'
    },
    async route(input) {
      assert.deepEqual(input, { text: '', imageText: '--- image ---\n修復行程頁\nTrip 旅程', selectedProjectId: 'trip' })
      return { projectId: 'trip', workflowId: 'trip-fix' }
    },
    async decide({ questions }) {
      assert.equal(questions.title.criteria.t0, '修復行程頁')
      assert.equal(questions.dueDate.criteria['2026-10-01'], '1 days from today')
      return { title: 't0', priority: 'high', dueDate: '2026-10-01' }
    },
    validDate: () => true
  })
  assert.deepEqual(result, { title: '修復行程頁', projectId: 'trip', workflowId: 'trip-fix', priority: 'high', dueDate: '2026-10-01' })
})

test('retains user text and omits unstated deadlines', async () => {
  const result = await suggest({ text: '處理一下', today: '2026-09-30' }, {
    async recognize() { throw new Error('No screenshot provided') },
    async route() { return { projectId: null, workflowId: null } },
    async decide() { return { title: 't0', priority: 'none', dueDate: 'none' } },
    validDate: () => true
  })
  assert.deepEqual(result, { title: '處理一下', projectId: null, workflowId: null, priority: 'none', dueDate: null })
})
