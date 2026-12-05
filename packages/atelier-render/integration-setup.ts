import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'
import { loadExtensions } from '@atelier-main/extensions/loader'
import { extensionLoaded, resetExtensionsForTest } from '@atelier-main/extensions/registry'

let installRoot: string | undefined
beforeAll(() => {
  resetExtensionsForTest()
  installRoot = mkdtempSync(join(tmpdir(), 'atelier-render-integration-'))
  const enabled = ['atelier-render', 'atelier-github-publication']
  for (const id of enabled) {
    const directory = join(installRoot, 'extensions', id)
    mkdirSync(directory, { recursive: true })
    const root = id === 'atelier-render' ? new URL('.', import.meta.url)
      : process.env.ATELIER_GITHUB_PUBLICATION_EXTENSION_ROOT ?? new URL('../atelier-github-publication/', import.meta.url)
    for (const filename of ['package.json', 'index.cjs']) {
      copyFileSync(typeof root === 'string' ? join(root, filename) : new URL(filename, root), join(directory, filename))
    }
  }
  writeFileSync(join(installRoot, 'extensions.json'), JSON.stringify({ enabled }))
  loadExtensions(installRoot)
  expect(enabled.every(extensionLoaded)).toBe(true)
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })
afterAll(() => {
  resetExtensionsForTest()
  if (installRoot) rmSync(installRoot, { recursive: true, force: true })
})
