import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['host/src/**/*.test.ts', 'packages/*/src/**/*.test.ts', 'app/src/**/*.test.ts'],
  },
})
