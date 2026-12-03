/**
 * Custody (constitution I4 and I12; rebuild plan P0 acceptance 6): no store field is named like a credential or
 * holds GitHub text (only ids, states and `*_sha256` digests); no route's answer carries the token's value; the log
 * of a full serve, plan and apply run carries neither the token, the launch token nor the access key.
 *
 * The idea of the hub's tests/test_app.py `test_relay_schema_has_nowhere_to_put_a_token`, applied to the core's
 * stored documents and to everything a request can make it say.
 */
import { AuditRowSchema, PlanSchema } from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { isCredentialKey } from "../src/index";
import { ACCESS, HOST, LAUNCH, makeHost, override, recorded, type TestHost, TOKEN } from "./helpers";

/** A token with no documented prefix (a GitHub Enterprise or test token): only its value can find it. */
const PLAIN = "plainTokenValue0123456789abcdefXYZ";

/** Every key a zod object schema can produce, at any depth. */
function keysOf(schema: ZodType, path = ""): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const type = def.type as string;
  if (type === "object") {
    const shape = def.shape as Record<string, ZodType>;
    return Object.entries(shape).flatMap(([k, v]) => [`${path}${k}`, ...keysOf(v, `${path}${k}.`)]);
  }
  if (type === "optional" || type === "nullable" || type === "default" || type === "readonly") {
    return keysOf(def.innerType as ZodType, path);
  }
  if (type === "array") return keysOf(def.element as ZodType, `${path}[].`);
  if (type === "record") return keysOf(def.valueType as ZodType, `${path}*.`);
  if (type === "union") return (def.options as ZodType[]).flatMap((o) => keysOf(o, path));
  return [];
}

/** Run every route once, plus a plan made and applied, and collect every answer (status, headers, body). */
async function exercise(host: TestHost, headers: Record<string, string> = {}): Promise<string[]> {
  const out: string[] = [];
  const keep = async (res: Response) => {
    out.push(`${res.status} ${JSON.stringify([...res.headers])} ${await res.text()}`);
  };
  const get = (path: string) => host.call(path, { headers });
  for (const path of [
    "/health",
    "/api/v1/session",
    "/api/v1/workspaces",
    "/api/v1/repos?workspace=acme",
    "/api/v1/repos?workspace=octo-demo",
    "/api/v1/repos/acme/web",
    "/api/v1/repos/acme/web/issues",
    "/api/v1/repos/acme/web/pulls",
    "/api/v1/repos/acme/web/runs",
    "/api/v1/repos/acme/web/runs/90008/jobs",
    "/api/v1/repos/acme/web/workflows",
    "/api/v1/prs?workspace=acme",
    "/api/v1/repos/acme/nothing-here",
    "/api/v1/nope",
    "/api/v1/openapi.json",
  ]) {
    await keep(await get(path));
  }
  const json = { ...headers, "content-type": "application/json" };
  const made = await host.call("/api/v1/plans", {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      action: "run.rerun_failed",
      workspace: "acme",
      targets: [{ repo: "acme/web", kind: "run", id: 90008 }],
    }),
  });
  const view = await made.clone().json();
  await keep(made);
  await keep(await get(`/api/v1/plans/${view.plan_id}`));
  await keep(await get("/api/v1/plans"));
  await keep(
    await host.call(`/api/v1/plans/${view.plan_id}/apply`, { method: "POST", headers: json, body: '{"confirm":true}' }),
  );
  await keep(await get("/api/v1/audit"));
  // Refusals say nothing more.
  await keep(await host.call("/api/v1/session", { headers, key: "wrong-key-value" }));
  await keep(await host.call("/api/v1/session", { headers, host: "evil.example" }));
  await keep(
    await host.call("/api/v1/plans", {
      method: "POST",
      headers: { ...json, origin: "https://evil.example" },
      body: "{}",
    }),
  );
  return out;
}

async function dumpStore(host: TestHost): Promise<string> {
  const plans = await host.store.listPlans({ login: "octo-demo", limit: 1000 });
  const audit = await host.store.listAudit({ limit: 1000 });
  return JSON.stringify({ plans, audit });
}

describe("the store has nowhere to put a token or GitHub text", () => {
  it("no stored field is named like a credential", () => {
    for (const [name, schema] of [
      ["Plan", PlanSchema],
      ["AuditRow", AuditRowSchema],
    ] as const) {
      const keys = keysOf(schema);
      expect(keys.length, name).toBeGreaterThan(10);
      const leaf = keys.map((k) => k.split(".").pop() as string);
      expect(
        leaf.filter((k) => isCredentialKey(k)),
        name,
      ).toEqual([]);
      // Free text is held only as digests.
      expect(
        leaf.filter((k) => /(^|_)(body|comment|text|display|html|markdown)$/.test(k)),
        name,
      ).toEqual([]);
      expect(keys.filter((k) => k.includes("texts_sha256")).length, name).toBeGreaterThan(0);
    }
  });

  it("after a plan and an apply, the store holds no title, body, comment or token", async () => {
    const host = makeHost({ dataDir: "/data" });
    await exercise(host);
    const stored = await dumpStore(host);
    expect(JSON.parse(stored).audit.length).toBeGreaterThan(0);
    const run = recorded(host, "/repos/acme/web/actions/runs/90008");
    const issues = recorded(host, "/repos/acme/web/issues") as unknown as { title: string; body?: string }[];
    const githubText = [
      String(run.display_title),
      String(run.name ? `${run.name} ` : "zz-none"),
      ...issues.map((i) => i.title),
      ...issues.map((i) => i.body).filter((b): b is string => typeof b === "string" && b.length > 12),
    ];
    for (const text of githubText) expect(stored, text).not.toContain(text);
    for (const secret of [TOKEN, LAUNCH, ACCESS]) expect(stored).not.toContain(secret);
    // The JSONL copy holds the same rows and nothing more.
    const file = host.auditFile.join("");
    expect(file.split("\n").filter(Boolean).length).toBe(JSON.parse(stored).audit.length);
    for (const text of [...githubText, TOKEN, LAUNCH]) expect(file).not.toContain(text);
  });
});

describe("no answer carries the token", () => {
  it("local mode: the operator's token appears in no status, header or body", async () => {
    const host = makeHost();
    const answers = await exercise(host);
    expect(answers.length).toBeGreaterThan(20);
    for (const a of answers) {
      expect(a).not.toContain(TOKEN);
      expect(a).not.toContain(LAUNCH);
    }
  });

  it("bring-your-own-token: the request's bearer is never echoed, shaped or not", async () => {
    for (const bearer of ["github_pat_test_Echo0123456789abcdefghij", PLAIN]) {
      const host = makeHost({ mode: "byot" });
      const answers = await exercise(host, { authorization: `Bearer ${bearer}` });
      expect(answers.some((a) => a.includes('"connected":true'))).toBe(true);
      for (const a of answers) expect(a).not.toContain(bearer);
    }
  });

  it("GitHub echoing the token back reaches no answer", async () => {
    const host = makeHost({ mode: "byot" });
    const headers = { authorization: `Bearer ${PLAIN}` };
    // A refusal whose text quotes the credential, on REST and on GraphQL.
    override(host, { path: "/repos/acme/web/pulls", status: 422, body: { message: `token ${PLAIN} is odd` } });
    host.recordings.graphql?.unshift({
      operation: "PrDetail",
      data: { nodes: [] },
      errors: [{ message: `field refused for ${PLAIN}`, type: "FORBIDDEN" }],
    });
    const pulls = await host.call("/api/v1/repos/acme/web/pulls", { headers });
    expect(pulls.status).toBe(400);
    expect(await pulls.text()).not.toContain(PLAIN);
    const prs = await host.call("/api/v1/prs?workspace=acme", { headers });
    const text = await prs.text();
    expect(text).toContain("graphql_partial");
    expect(text).not.toContain(PLAIN);
  });
});

describe("no log line carries a secret", () => {
  it("a full serve, plan and apply run, refusals and GitHub errors included", async () => {
    const host = makeHost({ guards: { accessKey: ACCESS } });
    await exercise(host);
    await exercise(host, { "x-githubai-key": ACCESS });
    // GitHub refusing the token, and failing outright, both log.
    override(host, { path: "/user", status: 401, body: { message: `Bad credentials for ${TOKEN}` } });
    await host.call("/api/v1/session");
    await host.call("/api/v1/workspaces");
    const lines = JSON.stringify(host.logs);
    expect(host.logs.length).toBeGreaterThan(10);
    expect(host.logs.some((l) => l.message === "plan applied")).toBe(true);
    for (const secret of [TOKEN, LAUNCH, ACCESS]) expect(lines).not.toContain(secret);
  });

  it("a token with no documented prefix is redacted by value", async () => {
    const host = makeHost({ mode: "byot" });
    // The app's own logger: an unexpected error that quotes a secret (routes are added before the first request).
    host.app.get("/api/v1/boom", () => {
      throw new Error(`exploded with ${LAUNCH} and ${PLAIN} inside`);
    });
    const headers = { authorization: `Bearer ${PLAIN}` };
    host.recordings.graphql?.unshift({
      operation: "PrDetail",
      status: 502,
      data: null,
      errors: [{ message: `upstream said ${PLAIN}` }],
    });
    await exercise(host, headers);
    const boom = await host.call("/api/v1/boom", { headers });
    expect(boom.status).toBe(500);
    const said = await boom.text();
    expect(said).not.toContain(LAUNCH);
    expect(said).not.toContain(PLAIN);
    const lines = JSON.stringify(host.logs);
    expect(lines).toContain("unexpected error");
    for (const secret of [PLAIN, LAUNCH]) expect(lines).not.toContain(secret);
  });
});

describe("the session document", () => {
  it("names the token's source and kind, never a prefix or a length", async () => {
    const host = makeHost();
    const res = await host.call("/api/v1/session", { host: HOST });
    const body = await res.json();
    expect(Object.keys(body.token).sort()).toEqual(["kind", "scopes", "source"]);
    expect(JSON.stringify(body)).not.toMatch(/ghp_|github_pat_|gho_|ghu_|ghs_/);
  });
});
