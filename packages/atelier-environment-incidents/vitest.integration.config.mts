import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible Atelier source checkout for the host integration suite')
const legacy = resolve(checkout, 'src/main/db/environment-incidents.ts')
const schema = existsSync(legacy) ? legacy : resolve(checkout, 'src/main/db/rust-schema.ts')
export default defineConfig({
  resolve: { alias: { '@atelier-main/db/environment-incidents': schema, '@atelier-main': resolve(checkout, 'src/main'), '@atelier-shared': resolve(checkout, 'src/shared') } },
  test: { environment: 'node', include: ['test/*.test.ts'] }
})
