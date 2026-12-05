import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const core = resolve(process.env.ATELIER_CORE_ROOT ?? process.env.ATELIER_HOST_CHECKOUT ?? process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_CHECKOUT ?? resolve(root, '../../core'))

export default defineConfig({
  root,
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@atelier-core': resolve(core, 'src') } },
  server: { fs: { allow: [root, core] } },
  test: {
    environment: 'jsdom',
    include: ['view/**/*.test.ts', 'view/**/*.test.tsx', 'test/host-workflow-page.test.tsx'],
    // The host's own DOM test setup (jest-dom, matchMedia, IndexedDB, zh-TW locale), then this package's port fixture.
    setupFiles: [resolve(core, 'src/test/test-isolation.ts'), resolve(core, 'src/renderer/test/setup.ts'), 'test/view-setup.ts'],
    // Same as the host: the page tests drive whole screens with real timers.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: 1
  }
})
