import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-ext-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Writes { path: text | Buffer } under dir at mode 0644. */
export function writeTree(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content, null, 2) + '\n')
    chmodSync(full, 0o644)
  }
}

/** A root with the real vendored SDK tarball, so verify reads the same host version CI uses. */
export function rootWithVendor(t) {
  const root = tempDir(t)
  mkdirSync(join(root, 'vendor'))
  const tarball = readdirSync(join(REPO, 'vendor')).find(name => name.endsWith('.tgz'))
  copyFileSync(join(REPO, 'vendor', tarball), join(root, 'vendor', tarball))
  return root
}

export function manifest(id, extra = {}) {
  return { name: id, version: '1.0.0', description: 'Test package', main: './index.cjs', engines: { atelier: '1.0.0' }, contributes: { features: ['demo'] }, ...extra }
}
