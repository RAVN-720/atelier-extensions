const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createBenchmarks, downstream } = require('../index.cjs')

async function evaluate(...replies) {
  const runCodex = async () => ({ sessionId: 'fixture', reply: replies.shift(), usage: { model: 'fixture' } })
  return createBenchmarks({ runCodex, ValidationError: Error, policyIdentity: 'fixture' })
    .runModelBenchmark({ runtime: 'codex', model: 'fixture', presetId: 'implement-1-1-v1' })
}

test('bounded reply copies preserve exact UTF-16 at a split surrogate boundary', async () => {
  const reply = 'x'.repeat(31_999) + '🙂' + 'z'.repeat(1024 * 1024)
  const { cases } = await evaluate(reply, ' '.repeat(32_000))
  assert.equal(cases[0].reply, reply.slice(0, 32_000))
  assert.deepEqual(cases.map(c => c.checks[0]), [
    { name: 'bounded_output', passed: false }, { name: 'bounded_output', passed: true }
  ])
})

test('literal checks survive unrelated malformed Unicode and escaped line breaks', async () => {
  const { cases } = await evaluate(
    JSON.stringify({ edits: [{ find: 'age < 65', replace: 'age <= 65' }], extra: '\ud800' }),
    JSON.stringify({ edits: [{ find: 'options.enabled || true', replace: '\n{}' }] })
  )
  assert.deepEqual(cases.map(c => c.checks.map(check => check.passed)), [
    [true, true, false, true, true, true], [true, true, false, true, false, true]
  ])
})

test('the in-place graph traversal agrees with transitive closure across cycles and isolated goals', () => {
  const n = 8
  let seed = 17
  for (let round = 0; round < 10; round++) {
    const paths = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j))
    const edges = []
    for (let k = 0; k < 12; k++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const from = seed % n, to = (seed >>> 16) % n
      paths[from][to] = true
      edges.push({ from_node_id: String(from), to_node_id: String(to) })
    }
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      paths[i][j] ||= paths[i][k] && paths[k][j]
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      assert.equal(downstream(edges, String(i), String(j)), paths[i][j])
    }
  }
})
