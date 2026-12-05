import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// The `vscode` module exists only inside the extension host: the tests alias it to a mock that records what the
// extension asks of the editor (test/vscode.mock.ts). P1 adds @vscode/test-electron for the real editor.
export default defineProject({
  resolve: {
    alias: { vscode: fileURLToPath(new URL("./test/vscode.mock.ts", import.meta.url)) },
  },
  test: {
    name: "vscode",
    include: ["test/**/*.test.ts"],
    // The browser test needs the built extension and Chromium: `npm run e2e -w vscode` (vitest.browser.config.ts).
    exclude: ["test/**/*.browser.test.ts"],
    environment: "node",
  },
});
