'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { textOf, withText } = require('./rich-text.cjs')

test('decode once for editing and preserve the exact source on an unchanged approval', () => {
  const body = '<body><h2>Plan</h2><p>Tom &amp; Pat &#x1f680; &#39; &quot; &apos; &#62; &amp;lt;</p><ul><li>A</li><li>B<br/>C</li></ul></body>'
  const text = 'Plan\nTom & Pat 🚀 \' " \' > &lt;\nA\nB\nC'
  assert.equal(textOf(body), text)
  assert.equal(withText(body, text), body)
})

test('keep links, paragraphs and list items when changing several text runs', () => {
  const link = '<a href="https://example.org/?a=1&amp;b=2"><b>Notes</b></a>'
  const body = '<body><p>Read ' + link + '.</p><ul><li>Monday</li><li>Friday</li></ul></body>'
  assert.equal(withText(body, 'Check Notes.\nTuesday\nFriday!'),
    '<body><p>Check ' + link + '.</p><ul><li>Tuesday</li><li>Friday!</li></ul></body>')
})

test('address duplicate labels by position and leave the href alone', () => {
  const body = '<body>Docs <a href="https://example.org/Docs">Docs</a> <strong>Docs</strong></body>'
  assert.equal(withText(body, 'Docs Guide Docs'), '<body>Docs Guide <strong>Docs</strong></body>')
  assert.equal(withText(body, 'Docs Docs Guide'), body.replace('>Docs</strong>', '>Guide</strong>'))
  assert.equal(withText(body, 'Docs Docs'), '<body>Docs <a href="https://example.org/Docs">Docs</a></body>')
})

test('typing at the edges of a link never expands its target area', () => {
  const link = '<a href="https://example.org">Guide</a>'
  const body = '<body><p>' + link + '</p></body>'
  assert.equal(withText(body, 'Read Guide!'), '<body><p>Read ' + link + '!</p></body>')
  assert.equal(withText(body, 'More'), '<body><p>More</p></body>')
})

test('new text is escaped even when replacing markup or inserting into an empty draft', () => {
  const text = 'One\n</body><a href="x"> & &lt;\n🚀'
  for (const body of ['<body></body>', '<body><strong>One</strong></body>', '<body>One<br/>two</body>']) {
    const changed = withText(body, text)
    assert.equal(textOf(changed), text)
    assert.ok(!changed.includes('<a '))
    assert.match(changed, /&lt;\/body&gt;&lt;a href="x"&gt; &amp; &amp;lt;/)
    assert.equal(withText(changed, ''), '<body></body>')
  }
})

test('support raw line breaks and joining paragraphs without losing inline styling', () => {
  const body = '<body><p>First</p><p><strong>Second</strong><br/>Third</p></body>'
  assert.equal(withText(body, 'First Second\nThird'), '<body>First <strong>Second</strong><br/>Third</body>')
  for (const text of ['First\nSecond Third', 'First\n\nSecond\nThird', '\nFirst\nSecond\nThird\n']) {
    assert.equal(textOf(withText(body, text)), text)
  }
})

test('a self-closing Asana mention is visible and can be retained or removed', () => {
  const body = '<body>Hi <a data-asana-gid="42"/>!</body>'
  assert.equal(textOf(body), 'Hi @42!')
  assert.equal(withText(body, 'Hello @42!'), body.replace('Hi', 'Hello'))
  assert.equal(withText(body, 'Hi!'), '<body>Hi!</body>')
})

test('a large paste across several runs remains editable', () => {
  const body = '<body>' + 'x'.repeat(5000) + '<em>unrelated</em></body>'
  const text = 'Changed 📝'.repeat(1000)
  assert.equal(textOf(withText(body, text)), text)
})

test('rewriting or deleting a link never leaves an invisible or misleading destination', () => {
  const linked = '<body><a href="https://example.org">Guide</a> is ready.</body>'
  assert.equal(withText(linked, 'New text'), '<body>New text</body>')
  assert.equal(withText(linked, 'is ready.'), '<body>is ready.</body>')
  const url = '<body><a href="https://example.org">https://example.org</a></body>'
  assert.equal(withText(url, 'https://example.net'), '<body>https://example.net</body>')
  const mention = '<body><a data-asana-gid="42">@Sample</a> left</body>'
  assert.equal(withText(mention, 'Someone left'), '<body>Someone left</body>')
})
