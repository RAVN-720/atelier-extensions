import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to the compatible host checkout')
const alias = { '@atelier-host': resolve(checkout) }
// The suites read the host checkout's setup and sources: allow it, and compile JSX without React in scope.
const shared = { resolve: { alias, dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'vitest', '@testing-library/react', '@testing-library/jest-dom'] }, esbuild: { jsx: 'automatic' as const }, server: { fs: { allow: [resolve(checkout), resolve('.')] } } }
export default defineConfig({ ...shared, test: { projects: [
  { ...shared, test: { name: 'view', environment: 'jsdom', server: { deps: { inline: [/@tiptap/] } }, setupFiles: [resolve(checkout, 'src/renderer/test/setup.ts'), './view/test-setup.ts', './view/ui-harness.tsx'], include: ['view/src/client/**/*.test.ts', 'view/src/client/**/*.test.tsx', 'view/src/main/canvas-decision-screen.test.tsx'] } },
  { ...shared, test: { name: 'host', environment: 'node', setupFiles: [resolve(checkout, 'src/test/test-isolation.ts'), './view/test-setup.ts'], include: ['view/src/main/canvas-client.test.ts'] } },
] } })
