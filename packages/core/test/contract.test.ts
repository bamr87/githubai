/**
 * The foundation's contract checks: the createApp stub answers /health through the typed client, and the
 * engine's plain zod 4 schemas (named with `.meta({ id })`, no Hono import) become OpenAPI components through
 * @hono/zod-openapi. The core builder keeps or replaces these when the real routes land.
 */
import {
  AuditListSchema,
  DEFAULT_POLICY,
  ErrorBodySchema,
  HealthSchema,
  PlanApplyRequestSchema,
  PlanApplyResultSchema,
  PlanCreateRequestSchema,
  PlanViewSchema,
  PrQueueSchema,
  RepoDetailSchema,
  RunJobListSchema,
  SessionSchema,
  WorkspaceListSchema,
} from "@bamr87/githubai-engine";
import { type GithubClient, GithubError } from "@bamr87/githubai-github";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { hc } from "hono/client";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { type AppType, type CoreDeps, createApp, type Store } from "../src/index";

const unused = (): never => {
  throw new Error("not used by the stub");
};

const store: Store = {
  kind: "memory",
  putPlan: unused,
  getPlan: unused,
  listPlans: unused,
  acquireWriteSlot: unused,
  releaseWriteSlot: unused,
  countOps: unused,
  appendAudit: unused,
  listAudit: unused,
  health: async () => ({ plans: 0, audit: 0 }),
};

const deps: CoreDeps = {
  github: () => ({}) as GithubClient,
  tokenProvider: async () => null,
  store,
  policy: () => DEFAULT_POLICY,
  now: () => new Date("2026-12-01T00:00:00Z"),
  mode: "demo",
  version: "0.0.0-test",
  guards: { allowedHosts: ["127.0.0.1:4400", "localhost", "githubai.vscode"] },
};

describe("createApp stub", () => {
  it("answers GET /health", async () => {
    const res = await createApp(deps).request("/health");
    expect(res.status).toBe(200);
    expect(HealthSchema.parse(await res.json())).toEqual({ status: "ok", name: "githubai", version: "0.0.0-test" });
  });

  it("is reachable through hc<AppType> with no socket (the VS Code and in-tab path)", async () => {
    const app = createApp(deps);
    const client = hc<AppType>("http://githubai.vscode", {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init)),
    });
    const res = await client.health.$get();
    const body = await res.json();
    expect(body.version).toBe("0.0.0-test");
  });
});

describe("zod 4 schemas through @hono/zod-openapi", () => {
  it("emits every P0 document as a named OpenAPI 3.1 component", () => {
    const app = new OpenAPIHono();
    const docs = {
      "/session": SessionSchema,
      "/workspaces": WorkspaceListSchema,
      "/repo": RepoDetailSchema,
      "/jobs": RunJobListSchema,
      "/prs": PrQueueSchema,
      "/plan": PlanViewSchema,
      "/apply": PlanApplyResultSchema,
      "/audit": AuditListSchema,
    };
    for (const [path, schema] of Object.entries(docs)) {
      app.openapi(
        createRoute({ method: "get", path, responses: { 200: json(schema), 409: json(ErrorBodySchema) } }),
        unused,
      );
    }
    app.openapi(
      createRoute({
        method: "post",
        path: "/plans",
        request: { body: { content: { "application/json": { schema: PlanCreateRequestSchema } } } },
        responses: { 200: json(PlanViewSchema) },
      }),
      unused,
    );
    app.openapi(
      createRoute({
        method: "post",
        path: "/plans/apply",
        request: { body: { content: { "application/json": { schema: PlanApplyRequestSchema } } } },
        responses: { 200: json(PlanApplyResultSchema) },
      }),
      unused,
    );
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "githubai", version: "0.0.0" } });
    const names = Object.keys(doc.components?.schemas ?? {});
    for (const id of [
      "Session",
      "PrQueue",
      "PrRow",
      "PlanView",
      "PlanItemView",
      "ErrorBody",
      "AuditRow",
      "Mode",
      "Via",
    ]) {
      expect(names).toContain(id);
    }
    // An exhaustive enum-keyed record (zod 4's z.record(enum, …)) survives as a closed object.
    const counts = doc.components?.schemas?.PrCounts as { properties?: Record<string, unknown> };
    expect(counts.properties).toHaveProperty("who");
  });
});

describe("GithubError", () => {
  it("is matched by shape and says nothing about the token", () => {
    const err = new GithubError({
      status: 403,
      kind: "forbidden",
      method: "GET",
      path: "/repos/acme/web",
      message: "no",
    });
    expect(err.permission).toBe(true);
    expect(err.rateLimited).toBe(false);
    expect(JSON.stringify({ ...err, message: err.message })).not.toMatch(/gh[pousr]_|github_pat_/);
  });
});

function json(schema: z.ZodType) {
  return { description: "ok", content: { "application/json": { schema } } };
}
