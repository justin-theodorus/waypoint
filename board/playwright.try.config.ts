import { defineConfig, devices } from '@playwright/test'

/** For scripts/try-test.sh, which starts the stack that these need. */
export default defineConfig({
  testDir: 'try',
  testMatch: process.env.WAYPOINT_SCREENSHOTS ? 'screenshots.ts' : '*.spec.ts',
  forbidOnly: !!process.env.CI,
  // One at a time, because starting the stack again can disturb another browser.
  workers: 1,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
})
