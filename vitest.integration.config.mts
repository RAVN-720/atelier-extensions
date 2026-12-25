import { existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// npm workspace scripts run from the selected package. Explicitly opt in
// to each alias, setup file and test glob so fixture boundaries stay local.
const pkg = basename(process.cwd())
const checkout = process.env.ATELIER_CHECKOUT ??
  (pkg === 'atelier-jev-routing' ? process.env.ATELIER_CORE_SOURCE :
    pkg === 'atelier-prompt-scoring' ? process.env.ATELIER_CORE_CHECKOUT : undefined)
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier checkout')
const path = (part: string) => resolve(checkout, part)
const main = { '@atelier-main': path('src/main') }
const shared = { ...main, '@atelier-shared': path('src/shared') }
const tests = { ...shared, '@atelier-test': path('src/test') }
const fixtures = ['test-isolation.ts', 'task-complexity-fixture.ts', 'memory-admission-fixture.ts'].map(file => path('src/test/' + file))
const schema = (name: string) => {
  const legacy = path('src/main/db/' + name + '.ts')
  return { ['@atelier-main/db/' + name]: existsSync(legacy) ? legacy : path('src/main/db/rust-schema.ts') }
}
const node = { environment: 'node', include: ['test/*.test.ts'] }

function config() {
  switch (pkg) {
    case 'atelier-context-experiments':
    case 'atelier-realtime-voice':
      return defineConfig({ resolve: { alias: tests }, test: node })
    case 'atelier-workflow-growth': {
      const migrated = !existsSync(path('src/main/db/workflow-growth.ts')) && existsSync(path('src/main/db/rust-schema.ts'))
      return defineConfig({ resolve: { alias: migrated ? { ...schema('workflow-growth'), ...tests } : tests }, test: node })
    }
    case 'atelier-website-login':
      return defineConfig({ resolve: { alias: main }, test: node })
    case 'atelier-environment-incidents':
      return defineConfig({ resolve: { alias: { ...schema('environment-incidents'), ...shared } }, test: node })
    case 'atelier-workflow-incidents':
      return defineConfig({ resolve: { alias: { ...schema('workflow-incidents'), ...tests } },
        test: { ...node, include: [...node.include, 'test/*.test.mjs'], setupFiles: fixtures } })
    case 'atelier-model-evaluation':
      return defineConfig({ resolve: { alias: { ...schema('model-routing'), ...schema('change-records'), ...tests } },
        test: { ...node, setupFiles: fixtures, testTimeout: 30_000, hookTimeout: 30_000 } })
    case 'atelier-jev-routing':
      return defineConfig({ resolve: { alias: { ...shared, '@atelier/extension-sdk': path('packages/extension-sdk') } },
        test: { ...node, include: process.env.ATELIER_LEGACY_ROUTING === '1' ? ['test/**/*.test.ts'] : ['test/current.test.mjs'] } })
    case 'atelier-prompt-scoring':
      return defineConfig({ resolve: { alias: tests },
        test: { ...node, include: ['test/workflow-prompt-score.test.ts', 'test/prompt-scorer-compat.test.ts'] } })
    case 'atelier-quota-policy':
      return defineConfig({ resolve: { alias: { '@atelier-daemon': path('src/daemon'), '@atelier-mobile': path('apps/mobile/src'), ...tests } },
        esbuild: { jsx: 'automatic' }, test: { ...node, setupFiles: ['./test/setup.ts'], include: [...node.include, 'test/*.test.tsx'] } })
    case 'atelier-review-canvas': {
      const policy = path('src/main/rust-host-policy.json')
      return defineConfig({ resolve: { alias: {
        ...(existsSync(policy) ? { '@atelier-main/canvas-protocol-limits': policy } : {}), ...main, '@atelier-host': path('.')
      } }, test: { ...node, include: ['test/canvas-core-integration.test.ts'] } })
    }
    default: throw new Error('Run test:integration from a supported package')
  }
}
export default config()
