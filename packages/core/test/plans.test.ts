/**
 * The plan protocol on the core (constitution I1, I2; FR9, FR26, FR28; rebuild plan P0 acceptance 4): a preview from
 * live state, an apply only after a confirm, refused with 409 naming what moved, 403 without push permission, 404 for
 * another login's plan (as for a missing one), 410 once expired, within the caps (refused attempts and a login's
 * pending plans included) and one write slot per workspace, written with the acting token, and audited with how the
 * request authenticated.
 */
import {
  AuditListSchema,
  buildPlan,
  DEFAULT_POLICY,
  ErrorBodySchema,
  PlanApplyResultSchema,
  PlanListSchema,
  PlanViewSchema,
  policyOf,
} from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import { MAX_PENDING_PLANS } from "../src/plan-ops";
import { makeHost, NOW, override, recorded, sha256, type TestHost, TOKEN } from "./helpers";

const rerun = (repo: string, ...ids: number[]) => ({
  action: "run.rerun_failed" as const,
  workspace: repo.split("/")[0],
  targets: ids.map((id) => ({ repo, kind: "run" as const, id })),
});
const cancel = (repo: string, ...ids: number[]) => ({ ...rerun(repo, ...ids), action: "run.cancel" as const });
const CONFIRM = { confirm: true };

async function plan(host: TestHost, body: unknown, headers: Record<string, string> = {}) {
  const res = await host.post("/api/v1/plans", body, { headers });
  return res;
}

const posts = (host: TestHost, token: string | null = TOKEN) =>
  host.client(token).calls.filter((c) => c.method === "POST" && c.path !== "/graphql");

describe("POST /api/v1/plans", () => {
  it("previews the operation from the run's live state", async () => {
    const host = makeHost();
    const { status, body } = await plan(host, rerun("acme/web", 90008), { "x-githubai-via": "web" });
    expect(status).toBe(201);
    const view = PlanViewSchema.parse(body);
    expect(view.plan_id).toMatch(/^[0-9a-f]{16}$/);
    expect(view).toMatchObject({
      action: "run.rerun_failed",
      workspace: "acme",
      created_by: "octo-demo",
      via: "key",
      state: "pending",
      counts: { do: 1, skip: 0 },
      created_at: "2026-12-02T10:00:00Z",
      expires_at: "2026-12-02T10:15:00Z",
      can_apply: { ok: true },
    });
    expect(view.items[0]).toMatchObject({
      key: "acme/web/runs/90008",
      do: true,
      observed: { status: "completed", conclusion: "failure", run_attempt: 1 },
      request: { method: "POST", path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs" },
    });
    // Named by its number, as the button and the jobs panel name it, with the id second (F11).
    expect(view.items[0]?.description).toMatch(/^Re-run the failed jobs of run #411 \(id 90008\) in acme\/web/);
    expect(view.items[0]?.number).toBe(411);
    expect(view.items[0]?.display?.url).toMatch(/^https:\/\/github\.example\//);
    // Nothing is written to GitHub by a plan.
    expect(posts(host)).toHaveLength(0);
  });

  it("stores no display text: only ids, states and the core's own description", async () => {
    const host = makeHost();
    const { body } = await plan(host, rerun("acme/web", 90008));
    const stored = await host.store.getPlan(body.plan_id);
    expect(stored).not.toBeNull();
    expect(JSON.stringify(stored)).not.toContain("display");
    expect(JSON.stringify(stored)).not.toContain(String(body.items[0].display.title));
  });

  it("offers a re-run only where GitHub re-runs: not a startup failure, not a run older than 30 days", async () => {
    const host = makeHost();
    const run = recorded(host, "/repos/acme/web/actions/runs/90008");
    override(host, { path: "/repos/acme/web/actions/runs/90008", body: { ...run, conclusion: "startup_failure" } });
    const old = { ...recorded(host, "/repos/acme/web/actions/runs/90005"), created_at: "2026-10-31T09:00:00Z" };
    // By GitHub's own clock on its answer (its Date header), a run made on 2026-10-31 is 32 days old.
    const date = { date: "Wed, 02 Dec 2026 10:00:00 GMT" };
    override(host, { path: "/repos/acme/web/actions/runs/90005", body: old, headers: date });
    const { body } = await plan(host, rerun("acme/web", 90008, 90005));
    expect(body.counts).toEqual({ do: 0, skip: 2 });
    const why = Object.fromEntries(body.items.map((i: { key: string; skip: string }) => [i.key, i.skip]));
    expect(why["acme/web/runs/90008"]).toMatch(/startup_failure.*no job ran/);
    expect(why["acme/web/runs/90005"]).toBe("started 32 days ago: GitHub re-runs a run only within 30 days");
    // An answer without GitHub's clock (a recorded world, as the demo is) is never judged by the host's: GitHub decides.
    const recordedWorld = makeHost({ mode: "demo" });
    override(recordedWorld, { path: "/repos/acme/web/actions/runs/90005", body: old });
    expect((await plan(recordedWorld, rerun("acme/web", 90005))).body.counts).toEqual({ do: 1, skip: 0 });
  });

  it("skips a run that cannot take the action, with the reason", async () => {
    const host = makeHost();
    const { body } = await plan(host, cancel("acme/web", 90008, 90009));
    expect(body.counts).toEqual({ do: 1, skip: 1 });
    const skipped = body.items.find((i: { key: string }) => i.key === "acme/web/runs/90008");
    expect(skipped).toMatchObject({ do: false, skip: expect.stringMatching(/already completed/) });
  });

  it("a lane's direct dispatch run is skipped, never re-run (constitution I7)", async () => {
    const host = makeHost();
    const run = recorded(host, "/repos/acme/web/actions/runs/90008");
    override(host, {
      path: "/repos/acme/web/actions/runs/90008",
      body: { ...run, path: ".github/workflows/claude-implement.yml", event: "workflow_dispatch" },
    });
    const { body } = await plan(host, rerun("acme/web", 90008));
    expect(body.items[0]).toMatchObject({ do: false, skip: expect.stringMatching(/Claude lane/) });
    expect(body.can_apply).toMatchObject({ ok: false, why: expect.stringMatching(/nothing to apply/) });
    const applied = await host.post(`/api/v1/plans/${body.plan_id}/apply`, CONFIRM);
    expect(applied.status).toBe(400);
    expect(posts(host)).toHaveLength(0);
  });

  it("reads a directly dispatched run's workflow at its head commit: a renamed caller of a lane is skipped (I7)", async () => {
    const host = makeHost();
    const run = recorded(host, "/repos/acme/web/actions/runs/90008");
    override(host, {
      path: "/repos/acme/web/actions/runs/90008",
      body: { ...run, path: ".github/workflows/ai-implement.yml", event: "workflow_dispatch" },
    });
    const caller =
      "on: workflow_dispatch\njobs:\n  go:\n    uses: bamr87/githubai/.github/workflows/claude-implement.yml@main\n";
    override(host, {
      path: "/repos/acme/web/contents/.github/workflows/ai-implement.yml",
      query: { ref: String(run.head_sha) },
      body: { type: "file", encoding: "base64", content: Buffer.from(caller).toString("base64") },
    });
    const { body } = await plan(host, rerun("acme/web", 90008));
    expect(body.items[0]).toMatchObject({ do: false, skip: expect.stringMatching(/calls a Claude lane/) });
    expect((await host.post(`/api/v1/plans/${body.plan_id}/apply`, CONFIRM)).status).toBe(400);
    expect(posts(host)).toHaveLength(0);
  });

  it("re-runs a direct dispatch whose workflow cannot be read only when its name is no lane's, and says why", async () => {
    const host = makeHost();
    const run = recorded(host, "/repos/acme/web/actions/runs/90008");
    override(host, {
      path: "/repos/acme/web/actions/runs/90008",
      body: { ...run, path: ".github/workflows/nightly.yml", event: "workflow_dispatch" },
    });
    const { body } = await plan(host, rerun("acme/web", 90008));
    expect(body.items[0]).toMatchObject({ do: true });
    expect(body.warnings.join(" ")).toMatch(/run #411 \(id 90008\) in acme\/web: nightly\.yml could not be read/);
    const lane = makeHost();
    override(lane, {
      path: "/repos/acme/web/actions/runs/90008",
      body: { ...run, path: ".github/workflows/claude-review.yml", event: "workflow_dispatch" },
    });
    const refused = await plan(lane, rerun("acme/web", 90008));
    expect(refused.body.items[0]).toMatchObject({ do: false, skip: expect.stringMatching(/could not be read/) });
  });

  it("429 past a login's pending plans, so a shared core cannot be flooded; other logins and expiry free it", async () => {
    const host = makeHost();
    for (let i = 0; i < MAX_PENDING_PLANS; i++) {
      await host.store.putPlan(
        buildPlan({
          action: "run.cancel",
          title: "Cancel runs",
          description: "filler",
          workspace: "acme",
          createdBy: "octo-demo",
          via: "key",
          now: NOW,
          items: [
            {
              key: `acme/web/runs/${1000 + i}`,
              target: { repo: "acme/web", kind: "run", id: 1000 + i },
              do: true,
              observed: { status: "queued" },
              description: "filler",
            },
          ],
        }),
      );
    }
    const full = await plan(host, cancel("acme/web", 90009));
    expect(full.status).toBe(429);
    expect(full.body.error).toMatchObject({ code: "cap_exceeded", retry_after_s: 900 });
    // Refused before anything was read from GitHub.
    expect(host.client(TOKEN).calls.filter((c) => c.path.includes("/actions/runs/"))).toHaveLength(0);
    host.clock.now = new Date(NOW.getTime() + 15 * 60 * 1000 + 1000);
    expect((await plan(host, cancel("acme/web", 90009))).status).toBe(201);
  });

  it("refuses what it cannot plan: other workspaces, other kinds, parameters, text, unknown runs, too many", async () => {
    const host = makeHost();
    const cases: [unknown, number, string][] = [
      [{ ...rerun("acme/web", 90008), workspace: "acme-labs" }, 400, "bad_request"],
      [{ ...rerun("acme/web", 90008), targets: [{ repo: "acme/web", kind: "issue", id: 1 }] }, 400, "bad_request"],
      [{ ...rerun("acme/web", 90008), params: { all: true } }, 400, "bad_request"],
      [{ ...rerun("acme/web", 90008), texts: { body: "hi" } }, 400, "bad_request"],
      [{ ...rerun("acme/web", 90008), action: "run.merge" }, 400, "bad_request"],
      [{ ...rerun("acme/web", 90008), workspace: "../x" }, 400, "bad_request"],
      [rerun("acme/web", 99999), 404, "not_found"],
      [rerun("acme/web", 90008, 90008), 400, "bad_request"],
      [rerun("acme/web", ...Array.from({ length: 51 }, (_, i) => 90001 + i)), 400, "bad_request"],
      [{}, 400, "bad_request"],
    ];
    for (const [body, status, code] of cases) {
      const res = await plan(host, body);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(status);
      expect(ErrorBodySchema.parse(res.body).error.code).toBe(code);
    }
  });

  it("a policy's plan cap refuses a larger plan (429)", async () => {
    const host = makeHost({ policy: policyOf({ caps: { plan_ops: 1 } }, DEFAULT_POLICY) });
    const res = await plan(host, cancel("acme/web", 90009, 90010));
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("cap_exceeded");
  });

  it("is bound to its creator and workspace: the same targets by the same login give the same id", async () => {
    const host = makeHost();
    const a = await plan(host, rerun("acme/web", 90008));
    const b = await plan(host, rerun("acme/web", 90008));
    expect(b.body.plan_id).toBe(a.body.plan_id);
    const c = await plan(host, cancel("acme/web", 90009));
    expect(c.body.plan_id).not.toBe(a.body.plan_id);
  });
});

describe("POST /api/v1/plans/{id}/apply", () => {
  it("applies after the confirm, with the acting token, and audits each operation", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008), { "x-githubai-via": "web" });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, {
      headers: { "x-githubai-via": "web" },
    });
    expect(status).toBe(200);
    const result = PlanApplyResultSchema.parse(body);
    expect(result).toMatchObject({
      plan_id: made.body.plan_id,
      state: "applied",
      applied_by: "octo-demo",
      via: "key",
      counts: { ok: 1, failed: 0, skipped: 0 },
    });
    expect(result.results[0]).toMatchObject({ key: "acme/web/runs/90008", ok: true, status: 201 });
    // The write went out once, carrying the acting token (constitution I1).
    const writes = posts(host);
    expect(writes.map((c) => c.path)).toEqual(["/repos/acme/web/actions/runs/90008/rerun-failed-jobs"]);
    expect(writes[0]?.bearerSha256).toBe(await sha256(TOKEN));
    // One audit row, listed by GET /audit and appended to the JSONL file.
    const audit = AuditListSchema.parse((await host.get("/api/v1/audit")).body);
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0]).toMatchObject({
      login: "octo-demo",
      workspace: "acme",
      via: "key",
      action: "run.rerun_failed",
      plan_id: made.body.plan_id,
      repo: "acme/web",
      target: "acme/web/runs/90008",
      number: 411,
      outcome: "ok",
      status: 201,
      error: null,
      id: result.results[0]?.audit_id,
    });
    expect(host.auditFile.join("")).toContain(`"plan_id":"${made.body.plan_id}"`);
    // The plan records it.
    const after = await host.get(`/api/v1/plans/${made.body.plan_id}`);
    expect(after.body).toMatchObject({ state: "applied", applied_by: "octo-demo", can_apply: { ok: false } });
  });

  it("a BYOT request's own bearer is the token that writes", async () => {
    const host = makeHost({ mode: "byot" });
    const bearer = "github_pat_test_PersonA_0123456789abcdef";
    const headers = { authorization: `Bearer ${bearer}` };
    const made = await host.post("/api/v1/plans", cancel("acme/web", 90009), { headers });
    const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, { headers });
    expect(res.status).toBe(200);
    const writes = posts(host, bearer);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.bearerSha256).toBe(await sha256(bearer));
  });

  it("409 naming what moved: the run changed between the preview and the apply", async () => {
    const host = makeHost();
    const made = await plan(host, cancel("acme/web", 90009));
    const run = recorded(host, "/repos/acme/web/actions/runs/90009");
    override(host, {
      path: "/repos/acme/web/actions/runs/90009",
      body: { ...run, status: "completed", conclusion: "success" },
    });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(409);
    const err = ErrorBodySchema.parse(body).error;
    expect(err.code).toBe("plan_moved");
    expect(err.moved).toEqual(
      expect.arrayContaining([
        { key: "acme/web/runs/90009", field: "status", planned: "in_progress", observed: "completed" },
        { key: "acme/web/runs/90009", field: "conclusion", planned: null, observed: "success" },
      ]),
    );
    expect(posts(host)).toHaveLength(0);
    expect((await host.store.getPlan(made.body.plan_id))?.state).toBe("stale");
    const audit = (await host.get("/api/v1/audit")).body;
    expect(audit.items[0]).toMatchObject({ outcome: "refused", error: "plan_moved", status: null });
  });

  it("409 when a target can no longer be read", async () => {
    const host = makeHost();
    const made = await plan(host, cancel("acme/web", 90009));
    override(host, { path: "/repos/acme/web/actions/runs/90009", status: 404, body: { message: "Not Found" } });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(409);
    expect(body.error.moved).toEqual([{ key: "acme/web/runs/90009", field: "exists", planned: true, observed: false }]);
  });

  it("403 from the live permission re-check: no push, no write", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/mobile", 94002));
    expect(made.status).toBe(201);
    expect(made.body.can_apply).toMatchObject({ ok: false, why: expect.stringMatching(/cannot push to acme\/mobile/) });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(403);
    expect(ErrorBodySchema.parse(body).error.code).toBe("no_permission");
    expect(posts(host)).toHaveLength(0);
    // The check reads GitHub live, past the ETag cache.
    const reads = host.client(TOKEN).calls.filter((c) => c.path === "/repos/acme/mobile");
    expect(reads.length).toBeGreaterThanOrEqual(2);
  });

  it("an organization's SAML single sign-on is said as such: never 'you cannot push', and nothing is written", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    const link = "https://github.example/orgs/acme/sso?authorization_request=AB12";
    override(host, {
      path: "/repos/acme/web",
      status: 403,
      body: { message: "Resource protected by organization SAML enforcement." },
      headers: { "x-github-sso": `required; url=${link}` },
    });
    // The preview's permission read cannot tell: it says so rather than "you cannot push".
    const view = await host.get(`/api/v1/plans/${made.body.plan_id}`);
    expect(view.body.can_apply).toEqual({ ok: false, why: "your permission on acme/web could not be read; try again" });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(403);
    expect(ErrorBodySchema.parse(body).error).toMatchObject({
      code: "sso_required",
      sso: { url: link, organization: "acme" },
    });
    expect(posts(host)).toHaveLength(0);
  });

  it("403 when the permission was lost after the preview", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    expect(made.body.can_apply.ok).toBe(true);
    const repo = recorded(host, "/repos/acme/web");
    override(host, {
      path: "/repos/acme/web",
      body: { ...repo, permissions: { admin: false, maintain: false, push: false, triage: false, pull: true } },
    });
    const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("no_permission");
    expect(posts(host)).toHaveLength(0);
  });

  it("404 for another login's plan, exactly as for a missing one; other logins see neither its plans nor its rows", async () => {
    const lin = {
      rest: [{ path: "/user", body: { login: "lin-acme", name: "Lin", avatar_url: null }, headers: {} }],
    };
    const a = "github_pat_test_PersonA_0123456789abcdef";
    const b = "github_pat_test_PersonB_0123456789abcdef";
    const host = makeHost({ mode: "byot", perToken: { [b]: lin } });
    const asA = { headers: { authorization: `Bearer ${a}` } };
    const asB = { headers: { authorization: `Bearer ${b}` } };
    const made = await host.post("/api/v1/plans", cancel("acme/web", 90009), asA);
    expect(made.body.created_by).toBe("octo-demo");
    const stolen = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, asB);
    const missing = await host.post("/api/v1/plans/0123456789abcdef/apply", CONFIRM, asB);
    expect([stolen.status, missing.status]).toEqual([404, 404]);
    // The two answers differ only by the id asked for: the apply tells B nothing about A's plans.
    expect(stolen.body.error.message.replace(made.body.plan_id, "ID")).toBe(
      missing.body.error.message.replace("0123456789abcdef", "ID"),
    );
    expect([stolen.body.error.code, missing.body.error.code]).toEqual(["not_found", "not_found"]);
    expect(host.client(b).calls.filter((c) => c.path.startsWith("/repos/"))).toHaveLength(0);
    expect(posts(host, b)).toHaveLength(0);
    expect((await host.get(`/api/v1/plans/${made.body.plan_id}`, asB)).status).toBe(404);
    expect((await host.get("/api/v1/plans", asB)).body.items).toEqual([]);
    // A applies its own; B's audit stays empty.
    expect((await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, asA)).status).toBe(200);
    expect((await host.get("/api/v1/audit", asA)).body.items).toHaveLength(1);
    expect((await host.get("/api/v1/audit", asB)).body.items).toEqual([]);
  });

  it("410 once the plan is older than 15 minutes", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    host.clock.now = new Date(NOW.getTime() + 15 * 60 * 1000 + 1000);
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(410);
    expect(body.error.code).toBe("plan_expired");
    expect(posts(host)).toHaveLength(0);
    const view = await host.get(`/api/v1/plans/${made.body.plan_id}`);
    expect(view.body).toMatchObject({ state: "expired", can_apply: { ok: false } });
  });

  it("400 confirm_required without a person's confirm", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    for (const body of [{}, { confirm: false }, { confirm: "yes" }]) {
      const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe("confirm_required");
    }
    const bare = await host.call(`/api/v1/plans/${made.body.plan_id}/apply`, { method: "POST" });
    expect(bare.status).toBe(400);
    expect(posts(host)).toHaveLength(0);
  });

  it("409 plan_not_pending for a second apply; the same plan made again is that record", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    expect((await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM)).status).toBe(200);
    const again = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("plan_not_pending");
    // GitHub's answer has not changed yet, so the identical plan has the same id: it is not reopened.
    const remade = await plan(host, rerun("acme/web", 90008));
    expect(remade.status).toBe(200);
    expect(remade.body).toMatchObject({ plan_id: made.body.plan_id, state: "applied", can_apply: { ok: false } });
    expect(posts(host)).toHaveLength(1);
  });

  it("404 for a plan that does not exist", async () => {
    const host = makeHost();
    const res = await host.post("/api/v1/plans/0123456789abcdef/apply", CONFIRM);
    expect(res.status).toBe(404);
    expect((await host.post("/api/v1/plans/not-an-id/apply", CONFIRM)).status).toBe(400);
  });

  it("refused applies count toward the hourly cap: past it, an apply reads nothing and records nothing", async () => {
    const host = makeHost({ policy: policyOf({ caps: { hourly_ops: 2 } }, DEFAULT_POLICY) });
    const made = await plan(host, rerun("acme/mobile", 94002));
    const apply = () => host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect([(await apply()).status, (await apply()).status]).toEqual([403, 403]);
    const reads = () => host.client(TOKEN).calls.filter((c) => c.path === "/repos/acme/mobile").length;
    const before = reads();
    const third = await apply();
    expect(third.status).toBe(429);
    expect(third.body.error).toMatchObject({ code: "cap_exceeded", retry_after_s: expect.any(Number) });
    expect(reads()).toBe(before);
    expect((await host.get("/api/v1/audit")).body.items).toHaveLength(2);
    expect(host.auditFile.join("").trim().split("\n")).toHaveLength(2);
    expect(posts(host)).toHaveLength(0);
  });

  it("429 at the hourly cap of the workspace, with retry_after_s", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    const at = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    await host.store.appendAudit(
      Array.from({ length: 200 }, (_, i) => ({
        id: `filler-${i}`,
        at,
        login: "someone",
        workspace: "acme",
        via: "key" as const,
        action: "run.cancel" as const,
        plan_id: "ffffffffffffffff",
        repo: "acme/web",
        target: `acme/web/runs/${i + 1}`,
        outcome: "ok" as const,
        status: 202,
        error: null,
      })),
    );
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(429);
    expect(body.error).toMatchObject({ code: "cap_exceeded", retry_after_s: expect.any(Number) });
    expect(posts(host)).toHaveLength(0);
    // A new plan in that workspace says so up front.
    const next = await plan(host, cancel("acme/web", 90009));
    expect(next.body.warnings.join(" ")).toMatch(/200 operations an hour/);
  });

  it("409 write_slot_busy while another plan holds the workspace", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    expect(await host.store.acquireWriteSlot("acme", "another-plan", NOW.getTime(), 60_000)).toBe(true);
    const busy = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe("write_slot_busy");
    await host.store.releaseWriteSlot("acme", "another-plan");
    expect((await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM)).status).toBe(200);
    // The apply gave the slot back.
    expect(await host.store.acquireWriteSlot("acme", "next", NOW.getTime(), 60_000)).toBe(true);
  });

  it("two applies of one plan at once: one writes, the other is refused", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    const [a, b] = await Promise.all([
      host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM),
      host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)?.body.error.code).toMatch(/write_slot_busy|plan_not_pending/);
    expect(posts(host)).toHaveLength(1);
    expect((await host.get("/api/v1/audit")).body.items).toHaveLength(1);
  });

  it("a write GitHub refuses is a failed result and a failed audit row, never GitHub's text", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008));
    override(host, {
      method: "POST",
      path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs",
      status: 500,
      body: { message: "Internal oops with secret detail" },
    });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(200);
    expect(body).toMatchObject({ state: "failed", counts: { ok: 0, failed: 1 } });
    expect(body.results[0]).toMatchObject({ ok: false, status: 500, error: "github_error" });
    const audit = (await host.get("/api/v1/audit")).body.items;
    expect(audit[0]).toMatchObject({ outcome: "failed", status: 500, error: "github_error" });
    expect(JSON.stringify(audit)).not.toContain("oops");
  });

  it("a refused token stops the rest: they are failed without a call", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90005, 90008));
    expect(made.body.counts.do).toBe(2);
    for (const id of [90005, 90008]) {
      override(host, {
        method: "POST",
        path: `/repos/acme/web/actions/runs/${id}/rerun-failed-jobs`,
        status: 401,
        body: { message: "Bad credentials" },
      });
    }
    const { body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(body.state).toBe("failed");
    expect(body.results.map((r: { error: string }) => r.error)).toEqual(["unauthorized", "unauthorized"]);
    expect(posts(host)).toHaveLength(1);
  });

  it("GitHub refusing one run (403 or 422) is that run's own outcome: the rest are still tried", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90008, 90005));
    expect(made.body.counts.do).toBe(2);
    override(host, {
      method: "POST",
      path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs",
      status: 403,
      body: { message: "Unable to retry this workflow run because it was created over a month ago" },
    });
    const { status, body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(status).toBe(200);
    expect(body).toMatchObject({ state: "partial", counts: { ok: 1, failed: 1 } });
    const by = Object.fromEntries(body.results.map((r: { key: string }) => [r.key, r]));
    expect(by["acme/web/runs/90008"]).toMatchObject({ ok: false, status: 403, error: "github_refused" });
    expect(by["acme/web/runs/90005"]).toMatchObject({ ok: true, status: 201 });
    expect(posts(host)).toHaveLength(2);
    const audit = (await host.get("/api/v1/audit")).body.items;
    const row = audit.find((r: { target: string }) => r.target === "acme/web/runs/90008");
    expect(row).toMatchObject({ outcome: "refused", status: 403, error: "github_refused" });
    expect(JSON.stringify(body)).not.toContain("no_permission");
    expect(JSON.stringify(audit)).not.toContain("over a month");
  });

  it("a mix of success and failure is partial", async () => {
    const host = makeHost();
    const made = await plan(host, rerun("acme/web", 90005, 90008));
    override(host, {
      method: "POST",
      path: "/repos/acme/web/actions/runs/90008/rerun-failed-jobs",
      status: 422,
      body: { message: "nope" },
    });
    const { body } = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(body).toMatchObject({ state: "partial", counts: { ok: 1, failed: 1 } });
  });

  it("records how the request authenticated, never the surface a client names in x-githubai-via", async () => {
    const forged = { "x-githubai-via": "web" };
    const bearer = { authorization: "Bearer github_pat_test_PersonA_0123456789abcdef" };
    for (const [mode, headers, via] of [
      ["local", forged, "key"],
      ["byot", { ...forged, ...bearer }, "bearer"],
      ["demo", forged, "demo"],
    ] as const) {
      const host = makeHost({ mode });
      const made = await plan(host, cancel("acme/web", 90009), headers);
      expect(made.body.via, mode).toBe(via);
      const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, { headers });
      expect([res.status, res.body.via], mode).toEqual([200, via]);
      const audit = AuditListSchema.parse((await host.get("/api/v1/audit", { headers })).body);
      expect(
        audit.items.map((r) => r.via),
        mode,
      ).toEqual([via]);
      expect(host.auditFile.join(""), mode).toContain(`"via":"${via}"`);
      expect(host.auditFile.join(""), mode).not.toContain('"via":"web"');
    }
  });

  it("VS Code applies are recorded as vscode whatever the webview says", async () => {
    const host = makeHost({ mode: "vscode", guards: { launchToken: undefined } });
    const made = await plan(host, cancel("acme/web", 90009), { "x-githubai-via": "web" });
    expect(made.body.via).toBe("vscode");
    const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM, {
      headers: { "x-githubai-via": "cli" },
    });
    expect(res.body.via).toBe("vscode");
  });

  it("demo mode plans and applies on the fixtures with no token", async () => {
    const host = makeHost({ mode: "demo" });
    const made = await plan(host, cancel("acme/web", 90009));
    const res = await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    expect(res.status).toBe(200);
    expect(posts(host, null)[0]?.bearerSha256).toBeNull();
  });
});

describe("GET /api/v1/plans and /api/v1/audit", () => {
  it("lists this login's plans, newest first, by workspace and state", async () => {
    const host = makeHost();
    await plan(host, rerun("acme/web", 90008));
    host.clock.now = new Date(NOW.getTime() + 60_000);
    await plan(host, rerun("acme-labs/sandbox", 96001));
    const all = PlanListSchema.parse((await host.get("/api/v1/plans")).body);
    expect(all.items.map((p) => p.workspace)).toEqual(["acme-labs", "acme"]);
    const acme = (await host.get("/api/v1/plans?workspace=acme")).body;
    expect(acme.items).toHaveLength(1);
    host.clock.now = new Date(NOW.getTime() + 15 * 60 * 1000 + 1000);
    const expired = (await host.get("/api/v1/plans?state=expired")).body;
    expect(expired.items.map((p: { workspace: string }) => p.workspace)).toEqual(["acme"]);
    expect((await host.get("/api/v1/plans?limit=1")).body).toMatchObject({ truncated: true });
    expect((await host.get("/api/v1/plans?state=nope")).status).toBe(400);
  });

  it("audit paging: limit and before", async () => {
    const host = makeHost();
    const made = await plan(host, cancel("acme/web", 90009, 90010, 90011));
    await host.post(`/api/v1/plans/${made.body.plan_id}/apply`, CONFIRM);
    const page = (await host.get("/api/v1/audit?limit=2")).body;
    expect(page.items).toHaveLength(2);
    expect(page.truncated).toBe(true);
    const before = (await host.get("/api/v1/audit?before=2026-12-02T09:00:00Z")).body;
    expect(before.items).toEqual([]);
    expect((await host.get("/api/v1/audit?before=yesterday")).status).toBe(400);
  });
});
