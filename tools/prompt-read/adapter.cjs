// Only scalar offsets cross the callback. A single small instance is reused.
// Large documents use a temporary memory which is never kept on the module.
const compiled = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const forms = ['prose', 'bullet', 'row', 'quote', 'heading', 'header', '', 'frontmatter', 'code', 'comment']
const locales = [null, 'ja', 'ko', 'zh-Hans', 'zh-Hant', 'en']
function reader() {
  let output, source, projection, edits
  function emit(kind, start, end, lineStart) {
    switch (projection) {
      case 0: output.push({ start, end, form: forms[kind], lineStart }); break
      case 1:
        if (/\p{L}/u.test(source.slice(start, end))) output.push({ kind: forms[kind], start, end, lineStart, lineEnd: end })
        break
      case 2: {
        const line = source.slice(start, end).trim()
        if (/[\p{L}\p{N}]/u.test(line)) output.push(line)
        break
      }
      case 3: output.push({ kind: forms[kind], start, end }); break
      case 6: output = { start, end }; break
      case 4: output = { end: lineStart, body: source.slice(start, end) }; break
    }
  }
  const guest = new WebAssembly.Instance(compiled, { env: {
    emit, code_unit: i => source.charCodeAt(i),
    edit_start: i => edits[i].start,
    edit_end: i => edits[i].end,
    deletion: i => edits[i].text === '',
    adjust: (i, start) => { edits[i] = { ...edits[i], start } }
  } }).exports
  return (text, mode, arg, next) => {
    source = text
    projection = mode >= 6 ? 6 : mode
    output = mode === 4 || mode >= 6 ? null : []
    try {
      if (mode === 6) {
        guest.point(text.length, arg.start, arg.end, arg.lineStart, next)
        return output
      }
      if (mode === 7) {
        edits = arg
        guest.order(edits.length)
        return edits
      }
      const size = text.length + (mode === 8 ? next.length : 0)
      const pointer = guest.reserve(size)
      const units = new Uint16Array(guest.memory.buffer, pointer, size)
      for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
      if (mode === 8) {
        for (let i = 0; i < next.length; i++) units[text.length + i] = next.charCodeAt(i)
        guest.match_sentence(text.length, arg.start, arg.end)
        return output
      }
      if (mode === 9) {
        guest.first_sentence()
        return output
      }
      const result = guest.scan(mode)
      return mode === 5 ? locales[result] : output
    } finally { output = source = edits = undefined }
  }
}
let small = reader()
let busy = false
function read(text, mode, arg, next) {
  if (mode === 4 && !text.startsWith('---\n')) return null
  // Getters on a caller's edit may enter the reader while Rust is running.
  if (busy || (mode !== 6 && mode !== 7 && text.length + (mode === 8 ? next.length : 0) > 32768))
    return reader()(text, mode, arg, next)
  busy = true
  try { return small(text, mode, arg, next) }
  catch (error) { small = reader(); throw error }
  finally { busy = false }
}

const frontMatter = text => read(text, 4)
function skillSummary(text) {
  const described = frontMatter(text)?.body.match(/^description:\s*(.+)$/m)?.[1]?.trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
  const first = described ? null : read(text, 9)
  const line = (described || (first ? text.slice(first.start, first.end) : '')).replace(/\s+/g, ' ')
  return line.length > 200 ? line.slice(0, 199) + '…' : line
}

function applyEdits(text, edits) {
  let out = '', at = 0
  for (const edit of edits) {
    if (edit.start < at || edit.end < edit.start || edit.end > text.length) throw new Error('Edits must be ordered, inside the text and not overlap')
    out += text.slice(at, edit.start) + edit.text
    at = edit.end
  }
  return out + text.slice(at)
}
function appendSentences(text, sentences) {
  const base = text.trimEnd(), added = sentences.map(sentence => '- ' + sentence.trimEnd()).join('\n')
  return !sentences.length ? text : base ? base + '\n' + added : added
}

module.exports = read
read.editor = {
  frontMatter, skillSummary, applyEdits, appendSentences,
  appendSentence: (text, sentence) => appendSentences(text, [sentence]),
  promptSentences: text => read(text, 0), promptLines: text => read(text, 1),
  hiddenLines: text => read(text, 2), hiddenRegions: text => read(text, 3),
  promptLocale: text => read(text, 5),
  sentenceAt: (sentences, range) => sentences.find(row => row.start <= range.start && range.end <= row.end) ?? null,
  removalRange: (text, row) => read(text, 6, row, row.form === 'prose' ? 0 : 1),
  withoutFinalPunctuation: (text, row) => read(text, 6, row, 2),
  orderEdits: (text, edits) => read(text, 7, [...edits].sort((a, b) => a.start - b.start || a.end - b.end)),
  rebaseRange: (before, after, range) => before === after ? range : read(before, 8, range, after)
}
