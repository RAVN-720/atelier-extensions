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
      { find: '@atelier-client', replacement: resolve(coreRoot, 'src/client') },
      { find: '@atelier-main', replacement: resolve(coreRoot, 'src/main') },
      { find: '@atelier-shared', replacement: resolve(coreRoot, 'src/shared') },
      { find: '@atelier-test', replacement: resolve(coreRoot, 'src/test') },
      { find: /^react$/, replacement: require.resolve('react') },
      { find: /^react\/jsx-runtime$/, replacement: require.resolve('react/jsx-runtime') },
      { find: /^react-dom$/, replacement: require.resolve('react-dom') },
      { find: /^react-dom\/client$/, replacement: require.resolve('react-dom/client') },
      { find: /^@testing-library\/react$/, replacement: require.resolve('@testing-library/react') },
      { find: /^@testing-library\/user-event$/, replacement: require.resolve('@testing-library/user-event') },
      { find: /^@testing-library\/jest-dom\/vitest$/, replacement: require.resolve('@testing-library/jest-dom/vitest').replace(/vitest\.js$/, 'vitest.mjs') },
      { find: /^lucide-react$/, replacement: require.resolve('lucide-react') },
      { find: /^vitest$/, replacement: require.resolve('vitest/package.json').replace(/package\.json$/, 'dist/index.js') },
      { find: /^better-sqlite3$/, replacement: require.resolve('better-sqlite3') },
      { find: /^drizzle-orm$/, replacement: require.resolve('drizzle-orm').replace(/index\.cjs$/, 'index.js') },
      { find: /^drizzle-orm\/better-sqlite3$/, replacement: require.resolve('drizzle-orm/better-sqlite3').replace(/index\.cjs$/, 'index.js') }
    ]
  },
  esbuild: { jsx: 'automatic' },
  server: { fs: { allow: [extensionRoot, coreRoot] } },
  test: {
    cache: false,
    include: ['test/*.test.ts', 'test/*.test.mjs', 'view/*.test.ts', 'view/*.test.tsx'],
    setupFiles: [resolve(coreRoot, 'src/test/test-isolation.ts')],
    environment: 'node',
    maxWorkers: 1
  }
}
