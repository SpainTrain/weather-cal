import { defineConfig, devices } from '@playwright/test'

// Production-bundle smoke test: `vite build` + `vite preview`, driven by a real
// browser. Run with `npm run test:smoke` (needs `npx playwright install
// chromium` once).

const PORT = 4173

// Dummy, non-secret config. Real values in a local .env are overridden (Vite
// gives process.env priority) so the smoke build can never target the real
// project; the spec also blocks every non-localhost request.
const smokeEnv = {
  VITE_FIREBASE_API_KEY: 'smoke-test-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-weather-cal.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'demo-weather-cal',
  VITE_FIREBASE_STORAGE_BUCKET: 'demo-weather-cal.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '000000000000',
  VITE_FIREBASE_APP_ID: '1:000000000000:web:0000000000000000000000',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-SMOKETEST0',
  VITE_GOOGLE_MAPS_API_KEY: 'smoke-test-maps-key',
  VITE_GOOGLE_MAPS_MAP_ID: 'smoke-test-map-id',
  VITE_FULLSTORY_ORG_ID: 'smoke-test-org',
}

export default defineConfig({
  testDir: 'test-smoke',
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}`,
  },
  projects: [{ name: 'chromium' }],
  webServer: {
    command:
      'npx vite build --outDir dist-smoke --emptyOutDir && ' +
      `npx vite preview --outDir dist-smoke --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    env: smokeEnv,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
