const assert = require('node:assert/strict')
const { test } = require('node:test')
const { lastJsonValue } = require('../dist/model-json.js')

test('keeps the last valid model correction in prose and skips incomplete tails', () => {
  assert.deepEqual(lastJsonValue('前文 [where] [1] [2, [3], "a]"] [4', '['), [2, [3], 'a]'])
  assert.deepEqual(lastJsonValue('🚀{"i":1} prose {"i":2,"a":"}"} {"i":', '{'), { i: 2, a: '}' })
  assert.deepEqual(lastJsonValue(String.raw`["escaped \" ]", "end"]`, '['), ['escaped " ]', 'end'])
  assert.deepEqual(lastJsonValue('[{] "open [3]', '['), [3])
  assert.deepEqual(lastJsonValue('[1] ["[2]"]', '['), ['[2]'])
  assert.equal(lastJsonValue('[bad] [', '['), undefined)
})

test('traverses deep malformed responses and reuses only the small scan window', () => {
  assert.deepEqual(lastJsonValue('['.repeat(100000) + '42]', '['), [42])
  assert.deepEqual(lastJsonValue('[]', '['), [])
  assert.equal(lastJsonValue('[', '['), undefined)
})
