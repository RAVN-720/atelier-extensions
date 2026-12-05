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
      { find: /^vitest$/, replacement: require.resolve('vitest/package.json').replace(/package\.json$/, 'dist/index.js') }
    ]
  },
  server: { fs: { allow: [extensionRoot, coreRoot] } },
  test: {
    cache: false,
    include: ['railway-deployment-proof.test.ts'],
    setupFiles: [resolve(coreRoot, 'src/test/test-isolation.ts')],
    environment: 'node',
    maxWorkers: 1
  }
}
