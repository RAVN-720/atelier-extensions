import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

test('candidate choice uses bounded UTF-16 windows and clears them even on early rejection', () => {
  const image = JSON.parse(readFileSync(new URL('../src/judge-wasm.json', import.meta.url), 'utf8'))
  let text, last
  const { exports: judge } = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(image.wasm, 'base64')), {
    judge: { fill(from, length, pointer) {
      assert.ok(length <= 4096)
      last = new Uint16Array(judge.memory.buffer, pointer, length)
      for (let i = 0; i < length; i++) last[i] = text.charCodeAt(from + i)
    } }
  })
  for (const input of ['i0', 'i39', 'i40', 'i', 'i０', 'i0\n', 'x0', 'i' + '0'.repeat(8192) + '39',
    'i' + '0'.repeat(4096) + 'x', 'i' + '9'.repeat(9000)]) {
    text = input
    const digits = /^i(\d+)$/.exec(text)
    const expected = digits && Number(digits[1]) < 40 ? Number(digits[1]) : -1
    assert.equal(judge.candidate_index(text.length, 40), expected)
    assert.ok(last.every(unit => unit === 0))
  }
})
