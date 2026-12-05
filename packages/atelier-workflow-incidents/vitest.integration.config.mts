import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier source checkout for the host integration suite')
export default defineConfig({
  resolve: { alias: { '@atelier-main': resolve(checkout, 'src/main'), '@atelier-shared': resolve(checkout, 'src/shared'), '@atelier-test': resolve(checkout, 'src/test') } },
  // Same boundary fixtures as core tests: no real processes or network, no classifier runs during task creation.
  test: { environment: 'node', include: ['test/*.test.ts', 'test/*.test.mjs'], setupFiles: ['test-isolation.ts', 'task-complexity-fixture.ts', 'memory-admission-fixture.ts'].map(file => resolve(checkout, 'src/test', file)) }
})
