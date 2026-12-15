import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

// This is a file format check. Never deserialize a pack or run project code.
const container = Buffer.from('\x02\x10\xa7webpack/lib/cache/PackFileCacheStrategy\x8dPackContainer', 'latin1')
export const sentinels = ['-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----', '-----BEGIN OPENSSH PRIVATE KEY-----',
  '-----BEGIN EC PRIVATE KEY-----', '-----BEGIN ENCRYPTED PRIVATE KEY-----', ':_authToken=']
export const overlap = Math.max(...sentinels.map(value => value.length)) - 1

// A forward-only sequence of small reads, shared by the synchronous file
// reader and the decompression stream. Payloads never enter the parser.
function* structure(index, requireProof) {
  const references = new Map()
  const header = yield [0, 8]
  const count = header.readUInt32LE(4)
  requireProof(header.readUInt32LE(0) === 0x01637077 && count > 0 && count <= 4096)
  const lengths = yield [8, count * 4]
  let offset = 8 + lengths.length
  for (let i = 0; i < count; i++) {
    const length = lengths.readInt32LE(i * 4)
    requireProof(length !== 0)
    if (index && i === 0) {
      requireProof(length >= container.length)
      const tag = yield [offset, container.length]
      requireProof(tag.equals(container))
    }
    if (length < 0) {
      // uint64 length followed by a decimal filename stem.
      requireProof(index && -length > 8 && -length <= 8 + 255 - '.pack'.length)
      const ref = yield [offset, -length]
      const stem = ref.toString('latin1', 8)
      requireProof(/^(0|[1-9]\d*)$/.test(stem) && !references.has(stem))
      references.set(stem, ref.readBigUInt64LE())
    }
    offset += Math.abs(length)
  }
  return { size: offset, references }
}

function siblings(entries, compressed, requireProof) {
  const index = compressed ? 'index.pack.gz' : 'index.pack'
  const old = compressed && entries.has(index + '.old')
  requireProof(entries.get('')?.type === 'dir' && entries.has(index) && entries.size <= (old ? 4098 : 4097))
  const files = new Map()
  for (const [name, entry] of entries) {
    if (!name) continue
    requireProof(entry.type === 'file' && entry.nlink === 1n)
    if (name === index || (old && name === index + '.old')) continue
    const match = (compressed ? /^(0|[1-9]\d*)\.pack\.gz$/ : /^(0|[1-9]\d*)\.pack$/).exec(name)
    requireProof(match)
    files.set(match[1], name)
  }
  requireProof(files.size > 0)
  return { files, index, old }
}

function checkReferences(references, sizes, complete, requireProof) {
  requireProof(references.size > 0 && (!complete || references.size === sizes.size))
  for (const [stem, size] of references) requireProof(sizes.get(stem) === size)
}

export function proveWebpackPacks({ entries, readRange, scanFile, requireProof }) {
  const { files, index } = siblings(entries, false, requireProof)
  function inspect(name) {
    const { size } = entries.get(name)
    const parser = structure(name === index, requireProof)
    let next = parser.next()
    while (!next.done) {
      const [offset, length] = next.value
      requireProof(offset + length <= size)
      next = parser.next(readRange(name, offset, length))
    }
    requireProof(next.value.size === size)
    return next.value.references
  }

  const sizes = new Map([...files].map(([stem, file]) => [stem, BigInt(entries.get(file).size)]))
  checkReferences(inspect(index), sizes, true, requireProof)
  for (const name of files.values()) inspect(name)
  scanFile(index)
  for (const name of files.values()) scanFile(name)
}

// Webpack writes one gzip member, without optional fields. Strip its fixed
// framing and verify exact deflate consumption, CRC and ISIZE. A gunzip stream
// alone would also accept concatenated members or trailing zero padding.
async function inflate(file, size, check, consume, requireProof) {
  requireProof(size > 18)
  const header = Buffer.alloc(10), trailer = Buffer.alloc(8)
  let position = 0, decoded = 0, crc = 0
  async function* body() {
    for await (const chunk of file) {
      check()
      const end = position + chunk.length
      requireProof(end <= size)
      if (position < 10) {
        chunk.copy(header, position)
        if (end >= 10) requireProof(header.readUInt32LE() === 0x00088b1f)
      }
      if (end > size - 8) chunk.copy(trailer, Math.max(position - size + 8, 0), Math.max(size - 8 - position, 0))
      const start = Math.max(0, 10 - position), stop = Math.min(chunk.length, size - 8 - position)
      position = end
      if (start < stop) yield chunk.subarray(start, stop)
    }
    requireProof(position === size)
  }
  const decoder = createInflateRaw({ chunkSize: 64 * 1024 })
  await pipeline(body(), decoder, async chunks => {
    for await (const chunk of chunks) {
      check()
      consume(chunk)
      crc = crc32(chunk, crc)
      decoded += chunk.length
    }
  })
  requireProof(position === size && decoder.bytesWritten === size - 18 &&
    crc === trailer.readUInt32LE(0) && decoded === trailer.readUInt32LE(4))
}

const readBudget = 4 * 1024 ** 3
export async function proveDevelopmentPacks({ entries, open, current, requireProof, budget = readBudget }) {
  const { files, index, old } = siblings(entries, true, requireProof)
  let compressed = Math.min(budget, readBudget), decoded = compressed
  const check = () => requireProof(current())
  async function inspect(name, isIndex) {
    const { size } = entries.get(name)
    requireProof((compressed -= size) >= 0)
    const parser = structure(isIndex, requireProof)
    let next = parser.next(), offset = 0, pending, tail = Buffer.alloc(0)
    check()
    await inflate(open(name), size, check, chunk => {
      requireProof((decoded -= chunk.length) >= 0)
      const bytes = Buffer.concat([tail, chunk])
      requireProof(!sentinels.some(value => bytes.includes(value)))
      tail = bytes.subarray(-overlap)
      const end = offset + chunk.length
      while (!next.done && next.value[0] < end) {
        const [start, length] = next.value
        pending ??= Buffer.alloc(length)
        chunk.copy(pending, Math.max(offset - start, 0), Math.max(start - offset, 0))
        if (end < start + length) break
        next = parser.next(pending)
        pending = undefined
      }
      offset = end
    }, requireProof)
    check()
    requireProof(next.done && next.value.size === offset)
    return next.value
  }

  const sizes = new Map()
  for (const [stem, file] of files) sizes.set(stem, BigInt((await inspect(file, false)).size))
  checkReferences((await inspect(index, true)).references, sizes, true, requireProof)
  if (old) checkReferences((await inspect(index + '.old', true)).references, sizes, false, requireProof)
}
