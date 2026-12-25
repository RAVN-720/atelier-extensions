// Only scalar offsets cross the callback. A single small instance is reused.
// Large documents use a temporary memory which is never kept on the module.
const compiled = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const forms = ['prose', 'bullet', 'row', 'quote', 'heading', 'header', '', 'frontmatter', 'code', 'comment']
const locales = [null, 'ja', 'ko', 'zh-Hans', 'zh-Hant', 'en']
function reader() {
  let output, source, projection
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
      case 4: output = { end: lineStart, body: source.slice(start, end) }; break
    }
  }
  const guest = new WebAssembly.Instance(compiled, { env: { emit } }).exports
  return (text, mode) => {
    const pointer = guest.reserve(text.length)
    const units = new Uint16Array(guest.memory.buffer, pointer, text.length)
    for (let i = 0; i < units.length; i++) units[i] = text.charCodeAt(i)
    source = text
    projection = mode
    output = mode === 4 ? null : []
    try {
      const result = guest.scan(mode)
      return mode === 5 ? locales[result] : output
    } finally { output = source = undefined }
  }
}
const small = reader()
module.exports = (text, mode) => {
  if (mode === 4 && !text.startsWith('---\n')) return null
  return (text.length <= 32768 ? small : reader())(text, mode)
}
