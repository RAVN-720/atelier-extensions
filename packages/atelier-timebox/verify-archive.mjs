// Frozen for hosts that predate the removal of daily planning. See ../../docs/timebox-archive.md.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { contentSha } from '../../tools/content-sha.mjs'
import { normalizedManifest, packFiles } from '../../tools/stage-dist.mjs'

const files = packFiles(import.meta.dirname).map(path => {
  const raw = readFileSync(join(import.meta.dirname, path))
  const bytes = path === 'package.json'
    ? Buffer.from(JSON.stringify(normalizedManifest(JSON.parse(raw)), null, 2) + '\n')
    : raw
  return { path, bytes }
})
assert.equal(contentSha(files), 'f9e1dbd6e7f0db9264b53d6a2f64ce12d93f96ce65485624be8d0ffed76f9848',
  'Legacy Timebox must match the published 1.2.23 package. Restore the source before making changes.')
