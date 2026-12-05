import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// `npm run e2e -w vscode`: the panel in Chromium under its own CSP (test/*.browser.test.ts). It needs the built
// extension and Playwright's Chromium, so `npm test` leaves it out (vitest.config.ts) and CI runs it beside the web
// UI's Playwright suite.
export default defineProject({
  resolve: {
    alias: { vscode: fileURLToPath(new URL("./test/vscode.mock.ts", import.meta.url)) },
  },
  test: {
    name: "vscode-browser",
    include: ["test/**/*.browser.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
