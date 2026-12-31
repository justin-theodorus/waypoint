import { test as base } from '@playwright/test'
import { type RunningServer, startServer } from './server.ts'

/** Playwright's test, with a server and the built board running. */
export const test = base.extend<{ closeContexts: void }, { server: RunningServer }>({
  server: [
    // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright requires a pattern here
    async ({}, provide) => {
      const server = await startServer()
      await provide(server)
      await server.stop()
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ server }, provide) => {
    await provide(server.url)
  },
  // Playwright leaves contexts from browser.newContext open until the worker ends.
  closeContexts: [
    async ({ browser }, provide) => {
      await provide()
      await Promise.all(browser.contexts().map((context) => context.close()))
    },
    { auto: true },
  ],
})
export { expect } from '@playwright/test'
