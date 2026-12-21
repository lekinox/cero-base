import { availableParallelism } from 'os'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  globalSetup: './setup.js',
  // a test opens up to four apps that pair over a local network
  timeout: 180_000,
  expect: { timeout: 45_000 },
  fullyParallel: true,
  workers: Math.min(4, Math.max(2, Math.floor(availableParallelism() / 3))),
  reporter: [['list']],
  use: { trace: 'retain-on-failure' }
})
