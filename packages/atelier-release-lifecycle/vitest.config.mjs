import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const extensionRoot = fileURLToPath(new URL('.', import.meta.url))
const coreRoot = resolve(process.env.ATELIER_CORE_ROOT ?? process.cwd())
const require = createRequire(resolve(coreRoot, 'package.json'))

export default {
  root: extensionRoot,
  resolve: {
    alias: [
      // Newer core checkouts expose these migrations from the Rust schema bridge.
      ...['release-evidence', 'release-lifecycle', 'release-runtime'].map(name => {
        const legacy = resolve(coreRoot, 'src/main/db/' + name + '.ts')
        return { find: '@atelier-main/db/' + name,
          replacement: existsSync(legacy) ? legacy : resolve(coreRoot, 'src/main/db/rust-schema.ts') }
      }),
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
    include: ['test/*.test.ts'],
    // The core suite's fixtures: engine tests spend no classifier call and are always admitted.
    setupFiles: ['test-isolation.ts', 'task-complexity-fixture.ts', 'memory-admission-fixture.ts'].map(file => resolve(coreRoot, 'src/test', file)),
    testTimeout: 30_000,
    hookTimeout: 30_000,
    environment: 'node',
    maxWorkers: 1
  }
}
