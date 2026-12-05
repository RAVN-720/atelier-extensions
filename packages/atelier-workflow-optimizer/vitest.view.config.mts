import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = fileURLToPath(new URL('.', import.meta.url))
const core = resolve(process.env.ATELIER_CORE_ROOT ?? process.env.ATELIER_HOST_CHECKOUT ?? process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_CHECKOUT ?? resolve(root, '../../core'))

const coreRequire = createRequire(resolve(core, 'package.json'))
const peers = Object.fromEntries(['react', 'react-dom', 'react-aria-components', 'lucide-react', 'framer-motion', '@testing-library/react'].map(name => [name, resolve(coreRequire.resolve(`${name}/package.json`), '..')]))

export default defineConfig({
  root,
  esbuild: { jsx: 'automatic' },
  // Core fixtures and the extension must share one React instance.
  resolve: { alias: { '@atelier-core': resolve(core, 'src'), ...peers } },
  server: { fs: { allow: [root, core] } },
  test: {
    environment: 'jsdom',
    server: { deps: { inline: ['@atelier/prompt-editor'] } },
    include: ['view/**/*.test.ts', 'view/**/*.test.tsx', 'test/host-workflow-page.test.tsx'],
    // The host's own DOM test setup (jest-dom, matchMedia, IndexedDB, zh-TW locale), then this package's port fixture.
    setupFiles: [resolve(core, 'src/test/test-isolation.ts'), resolve(core, 'src/renderer/test/setup.ts'), 'test/view-setup.ts'],
    // Same as the host: the page tests drive whole screens with real timers.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: 1
  }
})
