import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier source checkout for the host integration suite')
// New hosts moved the reply limit into the generated Rust policy.
const policy = resolve(checkout, 'src/main/rust-host-policy.json')
export default defineConfig({
  resolve: { alias: {
    ...(existsSync(policy) ? { '@atelier-main/canvas-protocol-limits': policy } : {}),
    '@atelier-main': resolve(checkout, 'src/main'), '@atelier-host': resolve(checkout) } },
  test: { environment: 'node', include: ['test/canvas-core-integration.test.ts'] }
})
