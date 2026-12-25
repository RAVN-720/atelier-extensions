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
    const length = key.length + text.length
    const ptr = engine.reserve(length)
    const bytes = Buffer.from(engine.memory.buffer, ptr, 2 * length)
    bytes.write(key, 'utf16le')
    bytes.write(text, key.length * 2, 'utf16le')
    const count = engine.compile(key.length)
    if (count < 0) throw Error(id + ' has invalid substitutions for ' + key)
    const ops = new Uint32Array(engine.memory.buffer, engine.program(), count)
    out[key] = count ? [text, [...ops.subarray(0, count / 2)], [...ops.subarray(count / 2)]] : text
  }
  const data = JSON.stringify(out) + '\n'
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== data) throw Error('Run node tools/catalog/generate.mjs for ' + id)
  } else if (!existsSync(file) || readFileSync(file, 'utf8') !== data) writeFileSync(file, data)
}
