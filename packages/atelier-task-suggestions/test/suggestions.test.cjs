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

test('keeps date matches across chunks beyond the title limit and trims in UTF-16 units', async () => {
  const head = '--- ignore\n' + '  --- keep\n' + ('task\n'.repeat(25))
  const transcript = head.padEnd(4093, ' ') + '2099-10-22 9999-66-88'
  const dates = []
  const result = await suggest({ text: '\uFEFF\n', image: {}, today: '2024-02-28' }, {
    async recognize() { return transcript },
    async route() { return { projectId: null, workflowId: null } },
    validDate(date) { dates.push(date); return date === '2099-10-22' },
    async decide({ questions }) {
      const { title, dueDate } = questions
      assert.equal(title.criteria.t0, '--- keep')
      assert.equal(title.criteria.t19, 'task')
      assert.equal(title.criteria.t20, '處理截圖中的事項')
      assert.equal(Object.keys(title.criteria).length, 21)
      assert.equal(dueDate.criteria['2024-02-29'], '1 days from today')
      assert.equal(dueDate.criteria['2099-10-22'], 'Date mentioned in content')
      assert.equal(dueDate.criteria['9999-66-88'], undefined)
      return { title: 't20', priority: 'none', dueDate: 'none' }
    }
  })
  assert.deepEqual(dates, ['2099-10-22', '9999-66-88'])
  assert.equal(result.title, '處理截圖中的事項')
})

test('keeps the typed title across line breaks and scans dates from both original sources', async () => {
  const text = 'a\nb'.padEnd(499, 'x') + '😀 2024-11-12'
  const dates = []
  const result = await suggest({ text: ' '.repeat(3596) + text, image: {}, today: '2024-11-01' }, {
    async recognize() { return 'screenshot\n2024-11-12' },
    async route() { return { projectId: null, workflowId: null } },
    validDate(date) { dates.push(date); return true },
    async decide({ questions }) {
      assert.deepEqual(questions.title.criteria, { t0: text.slice(0, 500) })
      assert.equal(questions.dueDate.criteria['2024-11-12'], 'Date mentioned in content')
      return { title: 't999', priority: 'none', dueDate: 'none' }
    }
  })
  assert.deepEqual(dates, ['2024-11-12', '2024-11-12'])
  assert.equal(result.title, text.slice(0, 500))
})

test('activation keeps routing failures visible', async () => {
  let feature
  require('../dist/index.cjs').activate({ features: { register(id, value) { assert.equal(id, 'task-suggestions'); feature = value } } })
  await assert.rejects(feature.suggest({ text: 'test', today: '2026-11-01' }, {
    async route() { throw new Error('routing failed') },
    async decide() { return { title: 't0', priority: 'none', dueDate: 'none' } }
  }), /routing failed/)
})
