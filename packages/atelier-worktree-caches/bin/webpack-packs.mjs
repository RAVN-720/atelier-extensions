// This is a file format check. Never deserialize a pack or run project code.
const container = Buffer.from('\x02\x10\xa7webpack/lib/cache/PackFileCacheStrategy\x8dPackContainer', 'latin1')

export function proveWebpackPacks({ entries, readRange, scanFile, requireProof }) {
  const index = 'index.pack'
  const references = new Set()
  requireProof(entries.get('')?.type === 'dir' && entries.has(index) && entries.size >= 3 && entries.size <= 4097)
  for (const [name, entry] of entries) {
    if (!name) continue
    requireProof(entry.type === 'file' && entry.nlink === 1n && (name === index || /^(0|[1-9]\d*)\.pack$/.test(name)))
  }

  function inspect(name) {
    const { size } = entries.get(name)
    requireProof(size >= 12)
    const header = readRange(name, 0, 8)
    const count = header.readUInt32LE(4)
    requireProof(header.readUInt32LE(0) === 0x01637077 && count > 0 && count <= 4096 && 8 + 4 * count <= size)
    const lengths = readRange(name, 8, count * 4)
    let offset = 8 + lengths.length
    for (let i = 0; i < count; i++) {
      const length = lengths.readInt32LE(i * 4)
      requireProof(length !== 0 && offset + Math.abs(length) <= size)
      if (name === index && i === 0) {
        requireProof(length >= container.length && readRange(name, offset, container.length).equals(container))
      }
      if (length < 0) {
        // A reference is a uint64 size followed by a decimal filename stem.
        // Bound it to a filesystem component before allocating a buffer.
        requireProof(name === index && -length > 8 && -length <= 8 + 255 - '.pack'.length)
        const ref = readRange(name, offset, -length)
        const stem = ref.toString('latin1', 8)
        const sibling = stem + '.pack'
        requireProof(/^(0|[1-9]\d*)$/.test(stem) && entries.has(sibling) && !references.has(sibling) &&
          ref.readBigUInt64LE() === BigInt(entries.get(sibling).size))
        references.add(sibling)
      }
      offset += Math.abs(length)
    }
    requireProof(offset === size)
  }

  inspect(index)
  requireProof(references.size > 0 && references.size + 2 === entries.size)
  for (const name of references) inspect(name)
  scanFile(index)
  for (const name of references) scanFile(name)
}
