'use strict'

// Only the original draft supplies markup. Text from the editor is never parsed as HTML.
const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }
const decode = text => text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-fA-F]+);/g, (all, name) => {
  if (name[0] !== '#') return names[name]
  const n = Number(name.slice(1).replace(/^x/, '0x'))
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all
}).replace(/\r\n?/g, '\n')
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const block = /^(?:p|h[1-6]|li|div|blockquote|pre|ul|ol)$/

// Keep original tags and untouched entities byte-for-byte. Block boundaries appear as
// editable newlines, but a final closing tag doesn't add a blank line to the editor.
function partsOf(body) {
  const parts = []
  let boundary = false, seen = false
  for (const [raw, slash, tag] of body.matchAll(/<!--[^]*?-->|<(\/?)([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi)) {
    const name = tag?.toLowerCase()
    const structural = block.test(name)
    // A self-closing mention has no label. Make it visible so deleting it removes the tag.
    const gid = name === 'a' && /\/>$/.test(raw) && /\sdata-asana-gid=["'](\d+)["']/i.exec(raw)?.[1]
    let text = tag || raw.startsWith('<!--') ? '' : decode(raw)
    if (gid) text = '@' + gid
    if (name === 'br') text = '\n'
    if (text) {
      if (boundary && !text.startsWith('\n')) parts.push({ raw: '', text: '\n', implicit: true })
      boundary = false
      seen = !text.endsWith('\n')
    }
    parts.push({ raw, text, structural, close: !!slash, name })
    if (structural) boundary = seen
  }
  return parts
}

const visible = parts => parts.map(p => p.text).join('')
const textOf = body => visible(partsOf(body))

// Strip the common prefix and suffix first. For several changes in one draft, use
// a bounded longest common subsequence to keep the unchanged runs in their own tags.
function changes(a, b) {
  let start = 0, end = a.length, stop = b.length
  while (start < end && start < stop && a[start] === b[start]) start++
  while (end > start && stop > start && a[end - 1] === b[stop - 1]) { end--; stop-- }
  const width = stop - start + 1, size = (end - start + 1) * width
  if (end === start || stop === start || size > 500000) return [[start, end, b.slice(start, stop).join('')]]
  const lengths = new Uint32Array(size)
  const at = (i, j) => (i - start) * width + j - start
  for (let i = end - 1; i >= start; i--) for (let j = stop - 1; j >= start; j--) {
    lengths[at(i, j)] = a[i] === b[j] ? 1 + lengths[at(i + 1, j + 1)]
      : Math.max(lengths[at(i + 1, j)], lengths[at(i, j + 1)])
  }
  const edits = []
  let i = start, j = start
  while (i < end || j < stop) {
    if (i < end && j < stop && a[i] === b[j]) { i++; j++; continue }
    const from = i, pos = j
    while (i < end || j < stop) {
      if (i < end && j < stop && a[i] === b[j]) break
      if (i < end && (j === stop || lengths[at(i + 1, j)] >= lengths[at(i, j + 1)])) i++
      else j++
    }
    edits.push([from, i, b.slice(pos, j).join('')])
  }
  return edits
}

function withText(body, newText) {
  const parts = partsOf(body), original = visible(parts)
  if (original === newText) return body
  if (!newText) return '<body></body>'
  const positions = []
  for (const [index, part] of parts.entries()) {
    part.chars = [...part.text]
    for (const offset of part.chars.keys()) positions.push({ index, part, offset })
  }
  for (const [from, to, added] of changes([...original], [...newText])) {
    const first = positions[from], previous = positions[from - 1]
    for (let i = from; i < to; i++) {
      const { part, offset } = positions[i]
      part.chars[offset] = ''
    }
    if (!added) continue
    if ((from < to && !first.part.implicit) || first?.offset) {
      first.part.chars[first.offset] = added + first.part.chars[first.offset]
      continue
    }
    // Insert outside adjacent links but inside the current paragraph or list item.
    let index
    if (previous && (!first || first.part.implicit)) {
      index = previous.index + 1
      while (parts[index]?.close && !parts[index].structural && parts[index].name !== 'body') index++
    } else {
      index = first?.index ?? parts.findIndex(p => p.close && p.name === 'body')
      while (parts[index - 1]?.name && !parts[index - 1].text && !parts[index - 1].structural &&
        !parts[index - 1].close && parts[index - 1].name !== 'body') index--
    }
    if (!parts[index]) return '<body>' + escape(newText) + '</body>'
    parts[index].before = escape(added)
  }
  // The editor displays labels, not hrefs. If a label changes, unlink it so that
  // a pasted URL or a rewritten sentence cannot silently point to the old target.
  let anchor, changed
  for (const part of parts) {
    part.edited = part.chars.join('')
    if (anchor && (part.before || part.edited !== part.text)) changed = true
    if (part.name !== 'a' || part.raw.endsWith('/>')) continue
    if (part.close) {
      if (anchor && changed) anchor.raw = part.raw = ''
      anchor = null
    } else {
      anchor = part
      changed = false
    }
  }
  function render(flatten) {
    return parts.map(part => {
      const text = part.edited
      const raw = flatten && part.structural ? '' : text === part.text && !(flatten && part.implicit) ? part.raw : escape(text)
      return (part.before || '') + raw
    }).join('').replace(/<(b|i|u|em|strong|s|code)\b[^<>]*><\/\1>/gi, '')
  }
  const result = render(false)
  // Joining paragraphs removes a structural break. Keep inline styles and links,
  // and represent the remaining breaks literally in that case.
  return textOf(result) === newText ? result : render(true)
}

module.exports = { textOf, withText }
