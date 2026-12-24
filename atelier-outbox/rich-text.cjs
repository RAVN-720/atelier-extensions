'use strict'

const { validateMentions } = require('./serialize.cjs')

// Only the original draft and validated people supply markup. Editor text is never parsed as HTML.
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
  const tokens = /<!--[^]*?-->|<(\/?)([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi
  const anchorEnd = /([^<]*)<\/a>/iy
  let token
  while ((token = tokens.exec(body))) {
    let [raw, slash, tag] = token
    const name = tag?.toLowerCase()
    const structural = block.test(name)
    let text = tag || raw.startsWith('<!--') ? '' : decode(raw)
    let person
    const gid = name === 'a' && /\sdata-asana-gid=["']([1-9]\d{0,31})["']/i.exec(raw)?.[1]
    if (gid) {
      const type = /\sdata-asana-type=["']([^"']+)["']/i.exec(raw)?.[1]
      const empty = raw.endsWith('/>')
      anchorEnd.lastIndex = tokens.lastIndex
      const end = !empty && anchorEnd.exec(body)
      const label = end ? decode(end[1]) : ''
      // A task or project can also have a GID. Keep its regular link intact.
      const user = type === 'user' || (!type && label.startsWith('@'))
      if ((empty || end) && (!label || (user && label.trim() && !/[\u0000-\u001f\u007f]/.test(label)))) {
        if (user) person = gid
        if (end) { raw += end[0]; tokens.lastIndex = anchorEnd.lastIndex }
        text = label || '@' + gid
      }
    }
    if (name === 'br') text = '\n'
    if (text) {
      if (boundary && !text.startsWith('\n')) parts.push({ raw: '', text: '\n', implicit: true })
      boundary = false
      seen = !text.endsWith('\n')
    }
    parts.push({ raw, text, structural, close: !!slash, name: gid && text ? undefined : name, person })
    if (structural) boundary = seen
  }
  return parts
}

const visible = parts => parts.map(p => p.text).join('')
const textOf = body => visible(partsOf(body))

function mentionsOf(body) {
  let start = 0
  const mentions = []
  for (const { text: label, person: id } of partsOf(body)) {
    const end = start + label.length
    if (id) mentions.push({ start, end, id, label })
    start = end
  }
  return mentions
}

function anchor({ id, label }) {
  return '<a data-asana-gid="' + id + '" data-asana-type="user">' + escape(label) + '</a>'
}

function plainHtml(text, mentions) {
  let html = '<body>', at = 0
  for (const mention of validateMentions('asana', text, mentions)) {
    html += escape(text.slice(at, mention.start)) + anchor(mention)
    at = mention.end
  }
  return html + escape(text.slice(at)) + '</body>'
}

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

function editText(body, parts, newText) {
  const original = visible(parts)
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

function withText(body, text, mentions) {
  const parts = partsOf(body)
  // Omitting spans keeps compatibility with drafts edited before chip support.
  if (mentions === undefined) return editText(body, parts, text)
  const selected = validateMentions('asana', text, mentions)
  if (!selected.length && !parts.some(p => p.person)) return editText(body, parts, text)

  // Diff each chip as one character absent from both revisions. Rebuild by
  // selection order, so even identical labels cannot swap IDs or acquire a link.
  const taken = new Set(body + visible(parts) + text)
  let code = 0xe000
  while (taken.has(String.fromCodePoint(code))) code++
  const marker = String.fromCodePoint(code)
  const saved = new Map()
  for (const part of parts) {
    if (!part.person) continue
    const key = part.person + ':' + part.text
    if (!saved.has(key)) saved.set(key, [])
    saved.get(key).push(part.raw)
    part.raw = part.text = marker
  }
  let masked = '', at = 0
  const links = selected.map(mention => {
    masked += text.slice(at, mention.start) + marker
    at = mention.end
    return saved.get(mention.id + ':' + mention.label)?.shift() || anchor(mention)
  })
  const source = parts.map(p => p.raw).join('')
  const edited = editText(source, parts, masked + text.slice(at))
  let index = 0
  const result = edited.replaceAll(marker, () => links[index++])
  if (index !== links.length || textOf(result) !== text) throw new Error('無法保留標註，請重新選擇。')
  return result
}

module.exports = { textOf, withText, mentionsOf, plainHtml }
