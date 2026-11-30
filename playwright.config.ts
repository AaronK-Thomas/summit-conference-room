import { defineConfig, devices } from '@playwright/test';

const PORT = 4331;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  // The checks judge the page as it settles. With reduced motion it is there at once, in exactly the
  // state the motion ends in; the "motion" tests in site.spec.ts turn it back on to test the motion.
  use: { baseURL: `http://localhost:${PORT}`, reducedMotion: 'reduce' },
  // Tests run against the production build, which is what ships.
  webServer: {
    command: `npm run build && npx astro preview --ignore-lock --port ${PORT}`,
    url: `http://localhost:${PORT}/`,
    // Never reuse a running server: it could be serving an old build. The port is test-only.
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
});
