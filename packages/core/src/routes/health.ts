/**
 * `GET /health`: liveness and the version, with no credential needed, so it says nothing else (a container's health
 * check, CI's `--check`). The Host guard still applies.
 */
import { HealthSchema } from "@bamr87/githubai-engine";
import { createRoute } from "@hono/zod-openapi";
import { type CoreContext, errors, json, router } from "../http";

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  summary: "Liveness and version",
  tags: ["health"],
  security: [],
  responses: {
    200: json(HealthSchema, "The core is up"),
    ...errors(421),
  },
});

export function healthRoutes(ctx: CoreContext) {
  return router().openapi(healthRoute, (c) =>
    c.json({ status: "ok" as const, name: "githubai" as const, version: ctx.deps.version }, 200),
  );
}
