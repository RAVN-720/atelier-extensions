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
      { find: '@atelier-main', replacement: resolve(coreRoot, 'src/main') },
      { find: /^vitest$/, replacement: require.resolve('vitest/package.json').replace(/package\.json$/, 'dist/index.js') },
      { find: /^better-sqlite3$/, replacement: require.resolve('better-sqlite3') },
      { find: /^drizzle-orm$/, replacement: require.resolve('drizzle-orm').replace(/index\.cjs$/, 'index.js') }
    ]
  },
  server: { fs: { allow: [extensionRoot, coreRoot] } },
  test: {
    cache: false,
    include: ['test/*.test.ts'],
    // Same boundary fixtures as core: task creation must not start a real classifier run.
    setupFiles: ['test-isolation.ts', 'task-complexity-fixture.ts', 'memory-admission-fixture.ts'].map(file => resolve(coreRoot, 'src/test', file)),
    environment: 'node',
    maxWorkers: 1
  }
}
