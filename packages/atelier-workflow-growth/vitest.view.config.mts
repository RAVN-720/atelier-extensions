import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { environment:'jsdom',include:['view/*.test.tsx'] },esbuild:{jsx:'automatic'} })
