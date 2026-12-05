import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to a compatible source checkout')
export default defineConfig({ resolve: { alias: { '@atelier-daemon': resolve(checkout, 'src/daemon'), '@atelier-mobile': resolve(checkout, 'apps/mobile/src'), '@atelier-main': resolve(checkout, 'src/main'), '@atelier-shared': resolve(checkout, 'src/shared'), '@atelier-test': resolve(checkout, 'src/test') } }, esbuild: { jsx: 'automatic' }, test: { environment: 'node', setupFiles: ['./test/setup.ts'], include: ['test/*.test.ts', 'test/*.test.tsx'] } })
