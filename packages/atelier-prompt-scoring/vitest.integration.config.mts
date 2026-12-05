import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'
const core = process.env.ATELIER_CHECKOUT ?? process.env.ATELIER_CORE_CHECKOUT
if (!core) throw new Error('Set ATELIER_CHECKOUT (or ATELIER_CORE_CHECKOUT) to the core checkout')
export default defineConfig({
  resolve: { alias: { '@atelier-main': resolve(core, 'src/main'), '@atelier-shared': resolve(core, 'src/shared'), '@atelier-test': resolve(core, 'src/test') } },
  test: { environment: 'node', include: ['test/workflow-prompt-score.test.ts', 'test/prompt-scorer-compat.test.ts'] }
})
