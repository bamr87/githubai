import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Vitest 5 has no workspace file: the projects are listed here, and each package's own vitest.config.ts
// sets its environment. `npm test` runs them all; `npm test -w <pkg>` one; `npm run test:coverage` adds coverage
// with the engine's NFR13 floor.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    projects: ["engine", "github", "core", "cli", "web", "vscode"],
    coverage: {
      provider: "v8",
      include: ["*/src/**/*.{ts,tsx}"],
      exclude: ["**/*.test.{ts,tsx}", "web/src/components/ui/**"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
      // NFR13: the engine's line coverage stays at 90 % or more (`npm run test:coverage`, CI's product job).
      thresholds: { "engine/src/**": { lines: 90 } },
    },
  },
});
