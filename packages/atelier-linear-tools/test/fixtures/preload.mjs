import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'

const steps = JSON.parse(readFileSync(process.env.WRITEBACK_TEST_STEPS, 'utf8'))

globalThis.fetch = async (url, init) => {
  const step = steps.shift()
  assert.ok(step, 'unexpected fetch')
  const body = JSON.parse(init.body)
  assert.equal(url, step.url)
  assert.equal(init.method, 'POST')
  assert.deepEqual(init.headers, step.headers)
  if (step.path) {
    assert.deepEqual(body, { path: step.path, input: step.input })
    assert.ok(init.signal instanceof AbortSignal)
  } else {
    assert.match(body.query, new RegExp(step.query))
    assert.deepEqual(body.variables, step.variables)
  }
  appendFileSync(process.env.WRITEBACK_TEST_TRACE, JSON.stringify(body) + '\n')
  return { ok: true, json: async () => step.response }
}
