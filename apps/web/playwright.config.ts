import { defineConfig, devices } from '@playwright/test';
import { QUIET_SEASON } from './e2e/quiet-season';

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:5180';

// E2e targets the dev web server at baseURL. Start the full stack from the
// repo root before running (`npm run dev:up`), which serves the web on 5180,
// or wire the same command into CI.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 1,
  retries: 0,
  use: {
    baseURL,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(baseURL).origin,
          localStorage: Object.entries(QUIET_SEASON).map(([name, value]) => ({ name, value }))
        }
      ]
    },
    locale: 'ru-RU',
    trace: 'retain-on-failure',
    // фейковые медиа — комната просит микрофон/WebRTC
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        ...(process.env.PLAYWRIGHT_WIDGET_E2E === '1' ? ['--test-third-party-cookie-phaseout'] : []),
        '--host-resolver-rules=MAP voice-gate.test 127.0.0.1'
      ]
    }
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
});
