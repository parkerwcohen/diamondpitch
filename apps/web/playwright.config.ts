import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "off",
    // Optional: use a preinstalled Chromium instead of Playwright's download (e.g. in CI containers).
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
  projects: [
    // iPhone screen, touch and user agent. Runs in Chromium unless E2E_WEBKIT=1 (real Safari engine; needs `npx playwright install webkit`).
    { name: "iphone", use: { ...devices["iPhone 14"], ...(process.env.E2E_WEBKIT ? {} : { browserName: "chromium" as const }) } },
    { name: "android", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
