import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const dir = fileURLToPath(new URL('.', import.meta.url))
const root = join(dir, '../..')
for (const line of readFileSync(join(dir, 'compiler.sha256'), 'utf8').trim().split('\n')) {
  const [expected, file] = line.split('  ')
  if (createHash('sha256').update(readFileSync(join(dir, file))).digest('hex') !== expected)
    throw Error('Rebuild the view compiler with sh tools/catalog/build.sh')
}
const { wasm } = JSON.parse(readFileSync(join(dir, 'compiler.json'), 'utf8'))
const engine = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64'))).exports
const check = process.argv.includes('--check')
const packages = join(root, 'packages')
function compile(id, key, text) {
  const length = key.length + text.length
  const ptr = engine.reserve(length)
  const bytes = Buffer.from(engine.memory.buffer, ptr, 2 * length)
  bytes.write(key, 'utf16le')
  bytes.write(text, key.length * 2, 'utf16le')
  const count = engine.compile(key.length)
  if (count < 0) throw Error(id + ' has invalid substitutions for ' + key)
  const ops = new Uint32Array(engine.memory.buffer, engine.program(), count)
  return [ops.subarray(0, count / 2), ops.subarray(count / 2)]
}

for (const id of readdirSync(packages)) {
  const input = join(packages, id, 'messages.json')
  const file = join(packages, id, 'messages.compiled.json')
  if (!existsSync(input)) {
    if (existsSync(file)) throw Error('Missing source catalog for ' + id)
    continue
  }
  if (existsSync(join(packages, id, 'messages.ts'))) throw Error('Duplicate source catalogs for ' + id)
  const catalog = JSON.parse(readFileSync(input, 'utf8'))
  const out = Object.create(null)
  for (const [key, text] of Object.entries(catalog)) {
    if (typeof text !== 'string' || !text.trim()) throw Error(id + ' has an empty translation for ' + key)
    const [first, second] = compile(id, key, text)
    out[key] = first.length ? [text, [...first], [...second]] : text
  }
  write(id, file, out)
}

function write(id, file, out) {
  const data = JSON.stringify(out) + '\n'
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== data) throw Error('Run node tools/catalog/generate.mjs for ' + id)
  } else if (!existsSync(file) || readFileSync(file, 'utf8') !== data) writeFileSync(file, data)
}

// Named workflow labels differ from source-key catalogs. The same Rust
// compiler validates both translations and permits a different slot order.
function segments(text, offsets) {
  const parts = []
  let start = 0
  for (let i = 0; i < offsets.length; i += 3) {
    if (start < offsets[i]) parts.push(text.slice(start, offsets[i]))
    parts.push(offsets[i + 2])
    start = offsets[i + 1]
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}
const pages = join(packages, 'atelier-workflow-optimizer/view')
const { labels, patterns, plan } = JSON.parse(readFileSync(join(pages, 'page-labels.json'), 'utf8'))
const compiled = { 'zh-Hant': { labels: {}, patterns: {}, plans: [[]] }, en: { labels: {}, patterns: {}, plans: [[]] } }
function pair(key, texts, targets, pattern) {
  if (!Array.isArray(texts) || texts.length !== 2 || texts.some(s => typeof s !== 'string' || !s.trim())) {
    throw Error('Missing workflow translation for ' + key)
  }
  const ops = compile('workflow label ' + key, ...texts)
  if (!pattern && ops[0].length) throw Error('Use a pattern for ' + key)
  targets.forEach((target, i) => { target[key] = pattern ? segments(texts[i], ops[i]) : texts[i] })
}
for (const [name, value] of Object.entries(labels)) {
  const targets = Object.values(compiled).map(c => c.labels)
  if (Array.isArray(value)) pair(name, value, targets, false)
  else {
    const group = targets.map(t => (t[name] = {}))
    for (const [key, texts] of Object.entries(value)) pair(key, texts, group, false)
  }
}
for (const [key, value] of Object.entries(patterns)) pair(key, value, Object.values(compiled).map(c => c.patterns), true)
function planVariants(locale) {
  const fields = [plan.separator, plan.mine, plan.automatic, plan.waiting].map(field => field[locale])
  const text = fields.join('')
  const ptr = engine.reserve(text.length)
  Buffer.from(engine.memory.buffer, ptr, text.length * 2).write(text, 'utf16le')
  const a = fields[0].length, b = a + fields[1].length
  const size = engine.compile_plans(a, b, b + fields[2].length)
  if (size < 0) throw Error('Each workflow count must occur once in its own clause')
  const data = new Uint32Array(engine.memory.buffer, engine.program(), size)
  const variants = []
  for (let i = 0; i < size;) {
    const length = data[i++]
    variants.push(String.fromCharCode(...data.subarray(i, i + length)))
    i += length
  }
  return variants
}
const variants = [planVariants(0), planVariants(1)]
for (let mask = 1; mask < 8; mask++) {
  pair(mask, variants.map(v => v[mask]), Object.values(compiled).map(c => c.plans), true)
}
write('workflow pages', join(pages, 'page-labels.compiled.json'), compiled)

// Owner prompt fields are resolved once at build time. Literal names and
// persona text from the host are never parsed as another template.
const owner = join(packages, 'atelier-owner-automation')
const fields = {
  ask: [], user: [], loop: ['ask'], project: ['name'], dispatch: [], prompts: [],
  envelope: ['id', 'name', 'handle', 'loop', 'persona', 'rules'],
  primary: ['window', 'extendedWindow', 'kpis', 'betLimit', 'quotaCap', 'fixLimit', 'ask', 'changePercent', 'errors', 'minTasks']
}
const charters = {}
for (const [name, keys] of Object.entries(fields)) {
  const names = keys.join('\0')
  const text = readFileSync(join(owner, 'charters', name + '.txt'), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '')
  if (!text.trim()) throw Error('Missing owner charter ' + name)
  const source = names + text
  const ptr = engine.reserve(source.length)
  Buffer.from(engine.memory.buffer, ptr, source.length * 2).write(source, 'utf16le')
  const size = engine.compile_named(names.length)
  if (size < 0) throw Error('Owner charter ' + name + ' must bind each declared field once')
  charters[name] = segments(text, new Uint32Array(engine.memory.buffer, engine.program(), size))
}
write('owner charters', join(owner, 'src/charters.compiled.json'), charters)
