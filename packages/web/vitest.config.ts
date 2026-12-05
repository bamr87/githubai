// The web UI's unit tests: beside the module they test (src/**/*.test.ts(x)), in jsdom. A test names the globals
// and build settings it needs (vi.stubGlobal, vi.stubEnv) and each is put back after the test, as in the hub's
// tools/console/web/vitest.config.ts; modules loaded fresh (vi.resetModules) get a longer ceiling.
import react from "@vitejs/plugin-react";
import { defineProject } from "vitest/config";

export default defineProject({
  plugins: [react()],
  test: {
    name: "web",
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    // The stylesheets are read as text by tokens.test.ts (?raw); nothing else imports CSS in a test.
    css: { include: [/\.css/] },
    unstubEnvs: true,
    unstubGlobals: true,
    restoreMocks: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
