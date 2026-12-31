import { test as base } from '@playwright/test'
import { type RunningServer, startServer } from './server.ts'

/** Playwright's test, with a server and the built board running. */
export const test = base.extend<object, { server: RunningServer }>({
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
})
export { expect } from '@playwright/test'
