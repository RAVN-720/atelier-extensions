import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The suites ported from core compare the commands with the daemon's own rules
// (identity reader, import hold), so they resolve core sources from ATELIER_CORE_ROOT.
const extensionRoot = fileURLToPath(new URL('.', import.meta.url))
const coreRoot = resolve(process.env.ATELIER_CORE_ROOT ?? process.cwd())
const require = createRequire(resolve(coreRoot, 'package.json'))

export default {
  root: extensionRoot,
  resolve: {
    alias: [
      { find: '@atelier-main', replacement: resolve(coreRoot, 'src/main') },
      { find: '@atelier-shared', replacement: resolve(coreRoot, 'src/shared') },
      { find: '@atelier-test', replacement: resolve(coreRoot, 'src/test') },
      { find: /^vitest$/, replacement: require.resolve('vitest/package.json').replace(/package\.json$/, 'dist/index.js') },
      { find: /^better-sqlite3$/, replacement: require.resolve('better-sqlite3') },
      { find: /^drizzle-orm$/, replacement: require.resolve('drizzle-orm').replace(/index\.cjs$/, 'index.js') },
      { find: /^drizzle-orm\/better-sqlite3$/, replacement: require.resolve('drizzle-orm/better-sqlite3').replace(/index\.cjs$/, 'index.js') }
    ]
  },
  server: { fs: { allow: [extensionRoot, coreRoot] } },
  test: {
    cache: false,
    include: ['test/vitest/*.test.mjs'],
    setupFiles: [resolve(coreRoot, 'src/test/test-isolation.ts')],
    environment: 'node',
    maxWorkers: 1
  }
}
