import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 5175);

/**
 * The crypto specs against a real RustPost server (docs/crypto.md 9.3,
 * "after integration"): the dev server proxies /api and /jmap to
 * RUSTPOST_DEV_SERVER, which must have the users of e2e/real-server.spec.ts.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: /real-server\.spec\.ts/,
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    ignoreHTTPSErrors: true,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
