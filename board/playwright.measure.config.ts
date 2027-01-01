import { defineConfig, devices } from '@playwright/test'

/** Not a test: prints how long large trips take to open, on this machine (ADR 0034). */
export default defineConfig({
  testDir: 'measure',
  workers: 1,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'] },
})
