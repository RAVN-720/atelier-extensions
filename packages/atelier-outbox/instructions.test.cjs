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
  // The scorer checks section length separately from each bullet's clarity.
  for (const section of chat) assert.ok(section.trim().split(/\s+/).length <= 45, section)
  const items = text.split(/^[-*] /m).map(item => item.trim()).filter(Boolean)
  const decisions = [
    item => item.includes('delivery wake') && item.includes('$ATELIER_TASK_HELPER') && pointers(item).length === 1,
    item => /guide.*unavailable/i.test(item) && /wake.*fields/i.test(item) &&
      /report.*missing.*incomplete.*blocker/i.test(item),
    item => item.includes('{"voiceOnly":true}'),
    item => item.includes('atelier-outbox.agent.propose @draft.json'),
    item => /propos.*send.*nothing/i.test(item),
    item => item.includes('訊息匣') && /\bid\b/i.test(item)
  ]
  for (const matches of decisions) assert.equal(items.filter(matches).length, 1, String(matches))
  for (const item of items) assert.equal(decisions.filter(matches => matches(item)).length, 1, item)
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
