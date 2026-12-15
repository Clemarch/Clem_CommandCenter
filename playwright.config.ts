import { defineConfig, devices } from '@playwright/test'

/**
 * Tests de parcours dans un vrai navigateur (V0.36) : l'app tourne comme sur l'iPhone
 * (écran, toucher), sans réseau réel. `npm run e2e` en local, et à chaque PR dans la CI.
 */
const PORT = 5179

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  use: {
    ...devices['iPhone 14'],
    browserName: 'chromium',
    baseURL: `http://localhost:${PORT}/`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
