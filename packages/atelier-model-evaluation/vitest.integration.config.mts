import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier checkout')
// Same boundary fixtures as core tests: no real processes, no classifier runs during task pickup.
const setupFiles = ['test-isolation.ts', 'task-complexity-fixture.ts', 'memory-admission-fixture.ts'].map(file => resolve(checkout, 'src/test', file))
// Newer core checkouts expose these migrations from the Rust schema bridge.
const migrations = Object.fromEntries(['model-routing', 'change-records'].map(name => {
  const legacy = resolve(checkout, 'src/main/db/' + name + '.ts')
  return ['@atelier-main/db/' + name, existsSync(legacy) ? legacy : resolve(checkout, 'src/main/db/rust-schema.ts')]
}))
export default defineConfig({ resolve: { alias: { ...migrations, '@atelier-main': resolve(checkout, 'src/main'), '@atelier-shared': resolve(checkout, 'src/shared'), '@atelier-test': resolve(checkout, 'src/test') } }, test: { environment: 'node', include: ['test/*.test.ts'], setupFiles, testTimeout: 30_000, hookTimeout: 30_000 } })
