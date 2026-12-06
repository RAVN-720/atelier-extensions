import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
const checkout = process.env.ATELIER_CHECKOUT
if (!checkout) throw new Error('Set ATELIER_CHECKOUT to the compatible host checkout')
// Host sources and their packages would otherwise load the checkout's own React next to this package's: one copy only.
const own = (name: string) => dirname(createRequire(import.meta.url).resolve(`${name}/package.json`))
const alias = { '@atelier-host': resolve(checkout), react: own('react'), 'react-dom': own('react-dom'), 'use-sync-external-store': own('use-sync-external-store') }
// The suites read the host checkout's setup and sources: allow it, and compile JSX without React in scope.
const shared = { resolve: { alias, dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'vitest', '@testing-library/react', '@testing-library/jest-dom'] }, esbuild: { jsx: 'automatic' as const }, server: { fs: { allow: [resolve(checkout), resolve('.')] } } }
// Core's test setup gives async queries 5 s; core runs its suites with 30 s per test, and so do these.
export default defineConfig({ ...shared, test: { testTimeout: 30_000, projects: [
  { ...shared, test: { name: 'view', testTimeout: 30_000, environment: 'jsdom', server: { deps: { inline: [/@tiptap/] } }, setupFiles: [resolve(checkout, 'src/renderer/test/setup.ts'), './view/test-setup.ts', './view/ui-harness.tsx'], include: ['view/src/client/**/*.test.ts', 'view/src/client/**/*.test.tsx', 'view/src/main/canvas-decision-screen.test.tsx'] } },
  { ...shared, test: { name: 'host', testTimeout: 30_000, environment: 'node', setupFiles: [resolve(checkout, 'src/test/test-isolation.ts'), './view/test-setup.ts'], include: ['view/src/main/canvas-client.test.ts'] } },
] } })
