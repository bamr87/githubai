// The web UI's end-to-end gate (constitution I13, plan acceptance 10 and 11): every route with axe at 1280 and 360
// px, the re-run plan flow including a 409, and the evidence screenshots, against a core serving the demo.
//
// GITHUBAI_E2E_URL names a core that is already running (the integrator's `serve --demo`, a container). Without it
// the suite starts one from the built CLI: `npm run build` first. GITHUBAI_E2E_KEY is the launch key, when the core
// asks for one; the helpers put it in the URL fragment the way `githubai serve` prints its link.
import { defineConfig, devices } from "@playwright/test";

const external = process.env.GITHUBAI_E2E_URL;
const BASE = external ?? "http://127.0.0.1:4400";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : "list",
  use: {
    baseURL: BASE,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: external
    ? undefined
    : {
        command: "node ../cli/dist/githubai.mjs serve --demo --port 4400",
        url: `${BASE}/health`,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
});
