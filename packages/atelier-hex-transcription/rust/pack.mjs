// Build-only. Keep the exact opencc-js 1.4.0 s2tw mapping and group priority.
import { Locale } from 'opencc-js/cn2t'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { normalizationChain, segmentation, conversionChain } = Locale.configs.s2tw
assert.equal(normalizationChain.length, 1)
assert.equal(conversionChain.length, 2)
assert.deepEqual(segmentation, conversionChain[0].slice(0, 2))
const encode = group => {
  const map = new Map()
  for (const source of [...group].reverse()) {
    for (const line of source.split('|')) {
      const [key, value] = line.split(' ')
      assert.ok(key && key.isWellFormed() && value?.isWellFormed())
      map.set(key, value)
    }
  }
  return map
}
const boundaries = encode(segmentation)
const words = [], tables = []
let position = 0
for (const [group, data] of [...normalizationChain, ...conversionChain].entries()) {
  const map = encode(data)
  const table = Buffer.alloc(4 + 12 * map.size)
  table.writeUInt32LE(map.size)
  let offset = 4
  for (const key of [...map.keys()].sort()) {
    const value = map.get(key)
    table.writeUInt32LE(position, offset)
    table.writeUInt16LE(key.length, offset + 4)
    table.writeUInt16LE(value.length, offset + 6)
    table.writeUInt32LE(Number(group === 1 && boundaries.has(key)), offset + 8)
    offset += 12
    words.push(key, value)
    position += 2 * (key.length + value.length)
  }
  tables.push(table)
}
writeFileSync(process.argv[2], Buffer.concat([...tables, Buffer.from(words.join(''), 'utf16le')]))
