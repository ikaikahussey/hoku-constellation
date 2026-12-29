import { defineConfig, devices } from '@playwright/test'

/**
 * Serves the production build under a path of another site, the way hoku.fm serves it, and checks
 * links, sign-in and forms there. `E2E_BASE_PATH=''` runs the sign-in checks at a domain root instead.
 *   npx playwright test -c playwright.path.config.ts
 */
const WEB = Number(process.env.E2E_WEB_PORT ?? 3110)
const FRONT = Number(process.env.E2E_FRONT_PORT ?? 3111)
const AUTH = Number(process.env.E2E_AUTH_PORT ?? 3112)
const PG = Number(process.env.E2E_PG_PORT ?? 54339)
const BASE = process.env.E2E_BASE_PATH ?? '/insiders'
process.env.E2E_BASE_PATH = BASE
// Under a path the site is reached through the hoku.fm stand-in; at a root, directly. The auth stand-in
// is on 127.0.0.1 and the site on localhost, so their cookies are separate, as in production.
const site = `http://localhost:${BASE ? FRONT : WEB}${BASE}`
const env = {
  E2E_WEB_PORT: String(WEB), E2E_FRONT_PORT: String(FRONT), E2E_AUTH_PORT: String(AUTH), E2E_PG_PORT: String(PG), E2E_BASE_PATH: BASE,
  E2E_SITE_URL: site, NEON_AUTH_BASE_URL: `http://127.0.0.1:${AUTH}/auth`, NEXT_PUBLIC_NEON_AUTH_URL: `http://127.0.0.1:${AUTH}/auth`,
}

export default defineConfig({
  testDir: 'tests/e2e-path',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: 'list',
  use: { baseURL: site, trace: 'retain-on-failure', ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' } },
  webServer: [
    { command: 'npx tsx --tsconfig tsconfig.scripts.json tests/e2e/db-server.ts', port: PG, timeout: 60_000, reuseExistingServer: false, env },
    { command: 'npx tsx --tsconfig tsconfig.scripts.json tests/e2e-path/servers.ts', port: AUTH, timeout: 60_000, reuseExistingServer: false, env },
    { command: 'bash tests/e2e/web.sh', port: WEB, timeout: 600_000, reuseExistingServer: false, env },
  ],
})
