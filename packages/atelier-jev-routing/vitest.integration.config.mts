import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
const core = process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_SOURCE
if (!core) throw new Error('Set ATELIER_CHECKOUT (or ATELIER_CORE_SOURCE) to the core checkout')
export default defineConfig({ resolve: { alias: {
  '@atelier-main': resolve(core, 'src/main'), '@atelier-shared': resolve(core, 'src/shared'),
  '@atelier/extension-sdk': resolve(core, 'packages/extension-sdk')
} }, test: { include: ['test/**/*.test.ts'], environment: 'node' } })
