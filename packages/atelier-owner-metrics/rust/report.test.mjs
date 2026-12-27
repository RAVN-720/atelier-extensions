import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const image = JSON.parse(readFileSync(new URL('../src/metrics-wasm.json', import.meta.url), 'utf8'))
const kernel = new WebAssembly.Module(Buffer.from(image.wasm, 'base64'))
const report = () => new WebAssembly.Instance(kernel).exports

test('the embedded report counts eligible retries separately from scored messages', () => {
  const day = report()
  const other = report()
  for (const [tag, attempts, eligible] of [[5, 2, true], [5, 3, true], [5, 0, false], [4, 0, true]]) {
    day.day_mood(day.mood_entry(tag, attempts), eligible)
  }
  assert.equal(day.day_pending(), 1)
  assert.equal(day.mood_mean(), -1)
  for (const tag of [0, 1, 3]) {
    assert.equal(day.mood_entry(tag, 0) < 0, tag === 3)
    day.day_mood(tag, true)
  }
  assert.equal(day.mood_mean(), 56.67)
  assert.equal(other.mood_mean(), -1)
  assert.equal(other.day_pending(), 0)
})
