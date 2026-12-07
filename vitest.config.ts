import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['test/global-setup.ts'],
    env: { NODE_ENV: 'test' },
    // The route tests share one database; files run one after another so they never see each other's rows.
    fileParallelism: false,
  },
})
