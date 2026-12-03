// client.ts is the one path from a page to the core: each call goes to its /api/v1 route through the transport the
// entry chose, an error answer becomes an ApiError with the core's code (and, for a 409, what moved), a core that
// cannot be reached is status 0, and an answer off the contract is reported without blanking the page.
// The hub's client.test.ts idea (no request leaves the file), over a fake transport.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCore, planView, SESSION } from "../test/fakeCore";
import { ApiError, api, errorFrom, repoPath, setTransport } from "./client";

afterEach(() => setTransport(null));

describe("errorFrom", () => {
  it("reads the core's error body: code, message, what moved, when to retry", () => {
    const e = errorFrom(409, {
      error: {
        code: "plan_moved",
        message: "The run moved since the plan was made",
        status: 409,
        moved: [{ key: "acme/web/runs/42", field: "status", planned: "completed", observed: "in_progress" }],
      },
    });
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: "plan_moved", message: "The run moved since the plan was made" });
    expect(e.moved).toEqual([
      { key: "acme/web/runs/42", field: "status", planned: "completed", observed: "in_progress" },
    ]);
    expect(
      errorFrom(429, { error: { code: "rate_limited", message: "slow down", status: 429, retry_after_s: 30 } })
        .retryAfterS,
    ).toBe(30);
  });

  it("falls back to the status line for a body that is not the core's", () => {
    expect(errorFrom(502, null, "Bad Gateway")).toMatchObject({ status: 502, code: null, message: "502 Bad Gateway" });
    expect(errorFrom(500, { error: { message: "boom" } }).message).toBe("boom");
  });
});

describe("the calls", () => {
  it("go to their /api/v1 routes, the workspace and the repository encoded", async () => {
    const core = fakeCore({
      "GET /api/v1/repos": () => ({ items: [], truncated: false }),
      "GET /api/v1/repos/acme/web.site/runs": () => ({ items: [], truncated: false }),
      "GET /api/v1/repos/acme/web.site/runs/42/jobs": () => ({ items: [], truncated: false }),
      "GET /api/v1/prs": () => ({}),
      "GET /api/v1/audit": () => ({ items: [], truncated: false }),
    });
    setTransport(core);
    await api.repos("acme");
    await api.runs("acme/web.site");
    await api.runJobs("acme/web.site", 42);
    await api.audit(null);
    expect(core.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/v1/repos?workspace=acme",
      "GET /api/v1/repos/acme/web.site/runs",
      "GET /api/v1/repos/acme/web.site/runs/42/jobs",
      "GET /api/v1/audit",
    ]);
    expect(repoPath("a b/c?d")).toBe("/api/v1/repos/a%20b/c%3Fd");
  });

  it("send a plan and its apply as JSON, the confirm exactly as the caller gave it", async () => {
    const core = fakeCore({
      "POST /api/v1/plans": () => planView(),
      "POST /api/v1/plans/p_1234abcd/apply": () => ({
        plan_id: "p_1234abcd",
        state: "applied",
        applied_at: "2026-12-02T10:01:00Z",
        applied_by: "octo",
        via: "key",
        results: [{ key: "acme/web/runs/42", ok: true, status: 201 }],
        counts: { ok: 1, failed: 0, skipped: 0 },
      }),
    });
    setTransport(core);
    const plan = await api.createPlan({
      action: "run.rerun_failed",
      workspace: "acme",
      targets: [{ repo: "acme/web", kind: "run", id: 42 }],
    });
    expect(plan.plan_id).toBe("p_1234abcd");
    const result = await api.applyPlan(plan.plan_id, { confirm: true });
    expect(result.counts.ok).toBe(1);
    expect(core.calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/plans/p_1234abcd/apply",
      body: { confirm: true },
    });
  });

  it("throw an ApiError with the core's code for a refusal", async () => {
    setTransport(
      fakeCore({
        "POST /api/v1/plans/p_old/apply": () => ({
          status: 410,
          body: { error: { code: "plan_expired", message: "expired", status: 410 } },
        }),
      }),
    );
    await expect(api.applyPlan("p_old", { confirm: true })).rejects.toMatchObject({
      status: 410,
      code: "plan_expired",
    });
  });

  it("say status 0 when the core cannot be reached", async () => {
    setTransport({
      kind: "http",
      via: "web",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
      onEvent: () => () => undefined,
    });
    await expect(api.session()).rejects.toMatchObject({ status: 0 });
  });

  it("report an answer off the contract and still return it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setTransport(fakeCore({ "GET /api/v1/session": () => ({ ...SESSION, mode: "sideways" }) }));
    const s = await api.session();
    expect(s.login).toBe("octo");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("GET /api/v1/session answered off the contract"));
  });

  it("read /health through the typed hono client", async () => {
    const core = fakeCore({ "GET /health": () => ({ status: "ok", name: "githubai", version: "0.8.0" }) });
    setTransport(core);
    expect(await api.health()).toEqual({ status: "ok", name: "githubai", version: "0.8.0" });
    expect(core.calls[0]?.path).toBe("/health");
  });
});
