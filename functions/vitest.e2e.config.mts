import { defineConfig } from 'vitest/config'

// End-to-end suite: the built lib/ against the Firestore emulator.
// Run from the repo root with `npm run test:e2e` (wraps firebase emulators:exec).
export default defineConfig({
  test: {
    include: ['test-e2e/**/*.test.ts'],
    testTimeout: 15000,
    hookTimeout: 30000,
  },
})
