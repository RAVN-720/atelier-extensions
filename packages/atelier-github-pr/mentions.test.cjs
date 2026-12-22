'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { mentions } = require('./mentions.cjs')

const yes = {
  plain: '@mei please look',
  'other case': 'cc @MEI.',
  'in brackets': '(@mei) and @kai',
  possessive: "that is @mei's call",
  'below a quote': '> earlier words\n@mei agreed?',
  'after a code block': '```\ncode\n```\n@mei see above',
  'list continuation': '- item\n\n    @mei this belongs to the item',
  'stray backtick': 'a ` b @mei',
  bold: '**@mei**',
  'after inline code': '`x` @mei `y`',
}
const no = {
  'longer login': '@mei-lin and @meister',
  'enterprise login': '@mei_corp',
  address: 'write to team@mei.example or a@mei',
  team: '@mei/reviewers',
  quoted: '> @mei please look\n\nDone.',
  'nested quote': '- > @mei\n',
  'fenced code': '```js\n@mei()\n```',
  'tilde fence': '~~~\n```\n@mei\n~~~',
  'unclosed fence': '```\n@mei',
  'inline code': 'use `@mei` or ``a ` @mei``',
  'indented code': 'Text\n\n    @mei decorator',
  comment: '<!-- @mei -->',
  'html code': '<code>@mei</code><pre>\n@mei</pre>',
  link: 'https://example.com/@mei',
  nothing: null,
}
for (const [name, text] of Object.entries(yes)) test('a mention: ' + name, () => assert.equal(mentions(text, 'mei'), true))
for (const [name, text] of Object.entries(no)) test('no mention: ' + name, () => assert.equal(mentions(text, 'mei'), false))
test('a login with a hyphen is matched whole', () => {
  assert.equal(mentions('@kai-lin ok', 'kai-lin'), true)
  assert.equal(mentions('@kai-lin ok', 'kai'), false)
})
