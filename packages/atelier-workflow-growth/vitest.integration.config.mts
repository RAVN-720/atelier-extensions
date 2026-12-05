import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier source checkout for the host integration suite')
export default defineConfig({
  resolve: { alias: { '@atelier-main': resolve(checkout, 'src/main'), '@atelier-shared': resolve(checkout, 'src/shared'), '@atelier-test': resolve(checkout, 'src/test') } },
  test: { environment: 'node', include: ['test/*.test.ts'] }
})
