'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { validateMentions, slackBody, slackDisplay, githubBoundary } = require('./serialize.cjs')
const { textOf, withText, mentionsOf, plainHtml } = require('./rich-text.cjs')

const mark = (start, id, label) => ({ start, end: start + label.length, id, label })

test('GitHub only accepts the exact selected login at a mention boundary', () => {
  const label = '@sample-name', id = 'sample-name'
  const valid = { ...mark(3, id, label), scope: 'scope-a' }
  assert.deepEqual(validateMentions('github', '👋 ' + label + '，請看', [valid]), [valid])
  for (const [prefix, suffix] of [['a', ''], ['\\', ''], ['', 'a'], ['', '/team'], ['', '-other'], ['', '_other']]) {
    assert.throws(() => validateMentions('github', prefix + label + suffix, [mark(prefix.length, id, label)]))
  }
  assert.throws(() => validateMentions('github', label, [mark(0, 'someone-else', label)]))
  assert.throws(() => validateMentions('github', '@bad/login', [mark(0, 'bad/login', '@bad/login')]))
})

test('GitHub suppresses autocomplete in code and comments, and restores it after closing delimiters', () => {
  const allowed = before => githubBoundary(before + '@sam', before.length, before.length + 4)
  for (const before of ['    ', '\t', '```js\n', '~~~\n', 'use `for ', 'use ``for ` ', '<!-- hidden ', '[docs](https://example.org/?q=']) {
    assert.equal(allowed(before), false, before)
  }
  for (const before of ['👋 ', '`code` ', '```js\noutput\n```\n', '~~~\n~~~\n', '<!-- hidden --> ']) {
    assert.equal(allowed(before), true, before)
  }
})

test('Slack preserves user and channel IDs even with duplicate names and plain lookalikes', () => {
  const names = { 'blue/U1': 'Jo', 'blue/W2': 'Jo', 'blue/C3': 'team', 'red/U4': 'Other' }
  const raw = '👋 <@U1> @Jo <@W2> <#C3> <@U4>'
  const { text, mentions } = slackDisplay(raw, names, 'blue')
  assert.equal(text, '👋 @Jo @Jo @Jo #team @U4')
  assert.deepEqual(mentions, [mark(3, 'U1', '@Jo'), mark(11, 'W2', '@Jo'), mark(15, 'C3', '#team'), mark(21, 'U4', '@U4')])
  assert.equal(slackBody(text, mentions), raw)
  assert.equal(slackBody(text, []), text)
  assert.throws(() => slackBody('@Jo', [mark(0, 'C1', '@Jo')]))
  assert.throws(() => slackBody('@Jo', [mark(0, 'U1><!here', '@Jo')]))
})

test('reject stale, overlapping, unordered and forged spans before serialization', () => {
  const first = mark(0, '12', '@Jo'), last = mark(4, '34', '@Jo')
  for (const mentions of [
    [first, first], [last, first], [{ ...first, start: -1 }], [{ ...last, end: 100 }], [{ ...first, label: '@Bo' }],
    [{ ...first, id: '4" href="bad' }], [null], null
  ]) {
    assert.throws(() => plainHtml('@Jo @Jo', mentions))
    assert.throws(() => withText('<body>@Jo @Jo</body>', '@Jo @Jo', mentions))
  }
})

test('Asana builds links only for selected spans and escapes editor text and labels', () => {
  const label = '@A & B </a><a data-asana-gid="9">', text = '👋 ' + label + ' @Jo & <script>'
  const selected = [mark(3, '12', label)]
  const expected = '<body>👋 <a data-asana-gid="12" data-asana-type="user">@A &amp; B &lt;/a&gt;&lt;a data-asana-gid="9"&gt;</a> @Jo &amp; &lt;script&gt;</body>'
  assert.equal(plainHtml(text, selected), expected)
  assert.equal(withText('<body></body>', text, selected), expected)
  assert.equal(textOf(expected), text)
  assert.deepEqual(mentionsOf(expected), selected)
})

test('Asana edits preserve existing user links, ordinary links, lists and formatting', () => {
  const person = '<a href="https://example.org/5" data-asana-type="user" data-asana-gid="15">Sam &amp; Co.</a>'
  const project = '<a data-asana-type="project" data-asana-gid="20">@Roadmap</a>'
  const body = '<body><strong>👋</strong><ul><li>' + person + '</li><li>' + project + '</li></ul></body>'
  const text = '👋\nSam & Co.\n@Roadmap', old = mark(3, '15', 'Sam & Co.')
  assert.equal(textOf(body), text)
  assert.deepEqual(mentionsOf(body), [old])
  assert.equal(withText(body, text, [old]), body)
  const edited = withText(body, text + ' @Jo!', [old, mark(text.length + 1, '22', '@Jo')])
  assert.equal(edited, body.replace('</li></ul>', ' <a data-asana-gid="22" data-asana-type="user">@Jo</a>!</li></ul>'))
  assert.deepEqual(mentionsOf(edited), [old, mark(text.length + 1, '22', '@Jo')])
  assert.equal(withText(edited, text, [old]), body)
})

test('Asana preserves the chosen ID when identical display names change place, change identity or become plain text', () => {
  const text = '@Jo @Jo @Jo'
  const before = plainHtml(text, [mark(0, '12', '@Jo'), mark(8, '34', '@Jo')])
  const after = [mark(0, '34', '@Jo'), mark(4, '56', '@Jo')]
  assert.equal(withText(before, text, after), plainHtml(text, after))
  assert.equal(withText(before, text, []), '<body>' + text + '</body>')
  assert.equal(withText(before, '', []), '<body></body>')
  assert.equal(withText(before, 'only @Jo', []), '<body>only @Jo</body>')
})

test('Asana chip insertion never nests anchors and never consumes private-use characters', () => {
  const body = '<body>&#xE000;<a href="https://example.org">Jo</a></body>'
  const text = '\ue000@Jo\ue001'
  const result = withText(body, text, [mark(1, '12', '@Jo')])
  assert.equal(result, '<body>&#xE000;<a data-asana-gid="12" data-asana-type="user">@Jo</a>\ue001</body>')
})

test('Asana identifies user links without inferring people from generic object IDs', () => {
  const body = '<body><a data-asana-gid="15" data-asana-type="user"/> <a data-asana-gid="20"></a> <a data-asana-gid="11">@Jo</a></body>'
  assert.equal(textOf(body), '@15 @20 @Jo')
  const mentions = [mark(0, '15', '@15'), mark(8, '11', '@Jo')]
  assert.deepEqual(mentionsOf(body), mentions)
  assert.equal(withText(body, textOf(body), mentions), body)
})

test('Asana sends a native mention and verifies the expanded link by ID after a rename', async () => {
  const providers = new Map()
  require('./index.cjs').activate({ features: { register: (name, impl) => providers.set(name, impl) } })
  const { execute } = providers.get('asana-outbox')
  const body = plainHtml('Hi @Jo', [mark(3, '12', '@Jo')])
  const draft = { action: 'asana.comment', target: 'https://app.asana.com/0/0/3', body }
  let gid = '12'
  const posted = []
  const request = async (path, method, payload) => {
    if (method) posted.push([path, method, payload])
    const html_text = '<body>Hi <a href="https://example.org/1" data-asana-gid="' + gid + '" data-asana-type="user">@Jo New</a></body>'
    return { data: { gid: '7', target: { gid: '3' }, resource_subtype: 'comment_added', html_text } }
  }
  const { id } = await execute({ draft, request, mode: 'send' })
  const read = () => execute({ draft, request, mode: 'read', externalId: id })
  assert.equal((await read()).match, true)
  gid = '15'
  assert.equal((await read()).match, false)
  assert.deepEqual(posted, [['/tasks/3/stories', 'POST', { data: { html_text: '<body>Hi <a data-asana-gid="12" data-asana-type="user">@Jo</a></body>' } }]])
})
