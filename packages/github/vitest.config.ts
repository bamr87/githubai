import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "github",
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
