import { fileURLToPath } from 'node:url'

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: { environment: 'jsdom', setupFiles: ['../../view-ui/test-setup.ts'], include: ['view/**/*.test.tsx'], maxWorkers: 1 }
}
