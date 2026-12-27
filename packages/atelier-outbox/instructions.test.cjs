'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { statSync } = require('node:fs')
const { join } = require('node:path')
const { contributes, files, name } = require('./package.json')

const chat = contributes.chatInstructions
// Every chat and owner run receives this text, so the rules live in the document it names.
const BUDGET = 800
const pointers = text => [...text.matchAll(/\.\.\/extensions\/([\w-]+)\/([\w./-]+\.md)/g)]

test('chat instructions stay within their budget and keep both triggers', () => {
  const text = chat.join('\n\n')
  assert.equal(chat.length, 2)
  assert.ok(text.length <= BUDGET, `${text.length} characters, budget ${BUDGET}`)
  for (const part of ['{"voiceOnly":true}', 'atelier-outbox.agent.propose @draft.json', 'A proposal is not a send', '訊息匣', 'delivery wake'])
    assert.ok(text.includes(part), part)
})

test('the document they point to exists and ships with the package', () => {
  const found = pointers(chat.join('\n\n'))
  assert.equal(found.length, 1)
  const [, id, path] = found[0]
  assert.equal(id, name)
  assert.ok(statSync(join(__dirname, path)).isFile(), path)
  assert.ok(files.includes(path), `${path} is missing from "files"`)
})

test('the outbox skill gives workflow steps the same text', () => {
  const [skill] = contributes.skills.filter(entry => entry.key === 'outbox')
  assert.equal(skill.text.replace(/^---\n[\s\S]*?\n---\n+/, '').trim(), chat.join('\n\n'))
})
