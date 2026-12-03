/**
 * The OpenAPI snapshot (constitution I11): the document the core serves at /api/v1/openapi.json equals the committed
 * packages/core/openapi.snapshot.json, so every route, parameter and schema change shows in review. After an
 * intended change, `npx vitest run --project core -u` (from packages/) rewrites the snapshot; in CI a missing or
 * different snapshot fails.
 *
 * The version in `info` is the product's and changes every release, so the snapshot holds a placeholder there.
 */
import { PLAN_ACTIONS, PR_ACTIONS } from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import { openApiDocument } from "../src/index";
import { makeHost } from "./helpers";

const SNAPSHOT_VERSION = "0.0.0-snapshot";

async function served() {
  const host = makeHost();
  const res = await host.call("/api/v1/openapi.json");
  expect(res.status).toBe(200);
  const doc = await res.json();
  doc.info.version = SNAPSHOT_VERSION;
  return { host, doc };
}

describe("the OpenAPI document", () => {
  it("equals the committed snapshot", async () => {
    const { doc } = await served();
    await expect(`${JSON.stringify(doc, null, 2)}\n`).toMatchFileSnapshot("../openapi.snapshot.json");
  });

  it("is what openApiDocument() builds without a request", async () => {
    const { host, doc } = await served();
    expect(JSON.parse(JSON.stringify(openApiDocument(host.app, SNAPSHOT_VERSION)))).toEqual(doc);
  });

  it("names every P0 route, the key as its security, and /health as open", async () => {
    const { doc } = await served();
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.security).toEqual([{ launchKey: [] }]);
    expect(doc.components.securitySchemes.launchKey).toMatchObject({
      type: "apiKey",
      in: "header",
      name: "x-githubai-key",
    });
    expect(doc.paths["/health"].get.security).toEqual([]);
    const ops = Object.entries(doc.paths as Record<string, Record<string, unknown>>).flatMap(([p, m]) =>
      Object.keys(m).map((verb) => `${verb.toUpperCase()} ${p}`),
    );
    expect(ops.sort()).toEqual(
      [
        "GET /health",
        "GET /api/v1/session",
        "GET /api/v1/workspaces",
        "GET /api/v1/repos",
        "GET /api/v1/repos/{owner}/{repo}",
        "GET /api/v1/repos/{owner}/{repo}/issues",
        "GET /api/v1/repos/{owner}/{repo}/pulls",
        "GET /api/v1/repos/{owner}/{repo}/runs",
        "GET /api/v1/repos/{owner}/{repo}/runs/{run_id}/jobs",
        "GET /api/v1/repos/{owner}/{repo}/workflows",
        "GET /api/v1/prs",
        "POST /api/v1/plans",
        "GET /api/v1/plans",
        "GET /api/v1/plans/{id}",
        "POST /api/v1/plans/{id}/apply",
        "GET /api/v1/audit",
      ].sort(),
    );
  });

  it("every response of every route is a named component or the ErrorBody", async () => {
    const { doc } = await served();
    type Res = { content?: Record<string, { schema?: { $ref?: string } }> };
    type Op = { responses: Record<string, Res> };
    for (const [path, methods] of Object.entries(doc.paths as Record<string, Record<string, Op>>)) {
      for (const [verb, op] of Object.entries(methods)) {
        for (const [status, res] of Object.entries(op.responses)) {
          const ref = res.content?.["application/json"]?.schema?.$ref;
          expect(ref, `${verb} ${path} ${status}`).toMatch(/^#\/components\/schemas\/[A-Z]/);
          if (Number(status) >= 400) expect(ref).toBe("#/components/schemas/ErrorBody");
        }
      }
    }
  });

  it("no plan action or queue action merges or closes (PRD § 8)", async () => {
    const { doc } = await served();
    expect(doc.components.schemas.PlanAction.enum).toEqual([...PLAN_ACTIONS]);
    expect(doc.components.schemas.PrActionId.enum).toEqual([...PR_ACTIONS]);
    for (const list of [PLAN_ACTIONS, PR_ACTIONS] as readonly (readonly string[])[]) {
      expect(list.some((a) => /merge|close/.test(a))).toBe(false);
    }
  });
});
