/**
 * The plan protocol (constitution I2): identity over the observed state, the creator and the workspace; free text
 * held only as its digest; 15-minute expiry; the 50-per-plan and 200-per-hour caps; what moved; the order of the
 * apply's refusals; and the run controls as plan operations.
 */
import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildPlan,
  CAPS,
  canonicalJson,
  checkApplyPreconditions,
  checkHourlyCap,
  checkPlanCap,
  compareObserved,
  expiresAt,
  hourWindowStart,
  isExpired,
  movedRefusal,
  type Plan,
  type PlanItem,
  PlanRefusalError,
  PlanSchema,
  planId,
  policyOf,
  REFUSAL_STATUS,
  RERUNNABLE_CONCLUSIONS,
  RUN_ACTIONS,
  type Run,
  rerunRefusal,
  runName,
  runPlanItem,
  runPlanNote,
  runPlanSummary,
  sha256Hex,
  textMismatches,
  textsSha256,
} from "../src";

const NOW = new Date("2026-12-01T10:00:00Z");

function item(
  id: number,
  observed: PlanItem["observed"] = { status: "completed", conclusion: "failure", run_attempt: 1 },
): PlanItem {
  return {
    key: `acme/web/runs/${id}`,
    target: { repo: "acme/web", kind: "run", id },
    do: true,
    observed,
    description: `Re-run the failed jobs of run ${id}`,
    request: { method: "POST", path: `/repos/acme/web/actions/runs/${id}/rerun-failed-jobs` },
  };
}

function plan(over: Partial<Parameters<typeof buildPlan>[0]> = {}): Plan {
  return buildPlan({
    action: "run.rerun_failed",
    title: "Re-run failed jobs",
    description: "Re-run the failed jobs of 1 run",
    workspace: "acme",
    createdBy: "octocat",
    via: "key",
    now: NOW,
    items: [item(1)],
    ...over,
  });
}

const idOf = (over: Partial<Parameters<typeof planId>[0]> = {}) =>
  planId({
    action: "run.cancel",
    params: {},
    items: [{ key: "acme/web/runs/1", do: true, observed: { status: "queued", labels: ["b", "a"] } }],
    createdBy: "octocat",
    workspace: "acme",
    ...over,
  });

describe("sha256", () => {
  it("matches the published vectors and Web Crypto, for ASCII, UTF-8 and long input", async () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const text of ["Fix the login form", "héllo wörld · ✓ 🎉", "x".repeat(1000), "a\r\nb c", "\ud800 lone"]) {
      const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      const hex = Buffer.from(digest).toString("hex");
      expect(sha256Hex(text), JSON.stringify(text.slice(0, 20))).toBe(hex);
    }
  });
});

describe("plan identity", () => {
  it("is deterministic and canonical: key order and label order do not change it", () => {
    expect(idOf()).toMatch(/^[0-9a-f]{16}$/);
    expect(idOf()).toBe(idOf());
    expect(
      idOf({ items: [{ key: "acme/web/runs/1", do: true, observed: { labels: ["a", "b"], status: "queued" } }] }),
    ).toBe(idOf());
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: undefined }] })).toBe('{"a":[2,{"d":3}],"b":1}');
  });

  it("changes when the observed state, the action, the params or a do/skip changes", () => {
    const base = idOf();
    expect(
      idOf({ items: [{ key: "acme/web/runs/1", do: true, observed: { status: "in_progress", labels: ["a", "b"] } }] }),
    ).not.toBe(base);
    expect(idOf({ action: "run.rerun_failed" })).not.toBe(base);
    expect(idOf({ params: { note: 1 } })).not.toBe(base);
    expect(
      idOf({ items: [{ key: "acme/web/runs/1", do: false, observed: { status: "queued", labels: ["a", "b"] } }] }),
    ).not.toBe(base);
  });

  it("binds the creator and the workspace, without regard to case", () => {
    expect(idOf({ createdBy: "hubot" })).not.toBe(idOf());
    expect(idOf({ workspace: "globex" })).not.toBe(idOf());
    expect(idOf({ createdBy: "OctoCat", workspace: "ACME" })).toBe(idOf());
  });

  it("covers the free text's digest", () => {
    expect(idOf({ textsSha256: textsSha256({ body: "one" }) })).not.toBe(
      idOf({ textsSha256: textsSha256({ body: "two" }) }),
    );
  });
});

describe("building a plan", () => {
  it("stores ids, states and digests only, and validates as a stored plan", () => {
    const p = plan({ texts: { body: "Please re-run: flaky network" } });
    expect(PlanSchema.parse(p)).toEqual(p);
    expect(p.state).toBe("pending");
    expect(p.expires_at).toBe("2026-12-01T10:15:00Z");
    expect(p.counts).toEqual({ do: 1, skip: 0 });
    expect(p.texts_sha256).toEqual({ body: sha256Hex("Please re-run: flaky network") });
    expect(JSON.stringify(p)).not.toContain("flaky network");
    expect(p.plan_id).toBe(
      planId({
        action: p.action,
        params: p.params,
        items: p.items,
        createdBy: "octocat",
        workspace: "acme",
        textsSha256: p.texts_sha256,
      }),
    );
  });

  it("refuses an empty plan, a target named twice and a plan over 50 operations", () => {
    expect(() => plan({ items: [] })).toThrow(PlanRefusalError);
    expect(() => plan({ items: [item(1), item(1)] })).toThrow(/appears twice/);
    const fifty = Array.from({ length: CAPS.planOps }, (_, i) => item(i + 1));
    expect(plan({ items: fifty }).counts.do).toBe(50);
    try {
      plan({ items: [...fifty, item(99)] });
      expect.unreachable();
    } catch (e) {
      expect((e as PlanRefusalError).refusal).toMatchObject({ code: "cap_exceeded", status: 429 });
    }
  });

  it("counts only operations that write against the cap, and a policy can tighten it", () => {
    const skipped = Array.from({ length: 50 }, (_, i) => ({ ...item(i + 1), do: i < 3 }));
    expect(checkPlanCap(skipped)).toBeNull();
    const tight = policyOf({ caps: { plan_ops: 2 } });
    expect(checkPlanCap(skipped, tight)?.code).toBe("cap_exceeded");
    expect(expiresAt(NOW, policyOf({ caps: { plan_ttl_s: 60 } }))).toBe("2026-12-01T10:01:00Z");
  });
});

describe("the hourly cap", () => {
  it("allows 200 operations an hour per workspace and says when to retry", () => {
    expect(checkHourlyCap(190, 10)).toBeNull();
    const refused = checkHourlyCap(195, 10, undefined, 120.2);
    expect(refused).toMatchObject({ code: "cap_exceeded", status: 429, retry_after_s: 121 });
    expect(checkHourlyCap(0, 11, policyOf({ caps: { hourly_ops: 10 } }))?.code).toBe("cap_exceeded");
    expect(hourWindowStart(NOW)).toBe("2026-12-01T09:00:00Z");
  });
});

describe("applying a plan", () => {
  const p = plan({ texts: { body: "hello" } });
  const ok = {
    plan: p,
    login: "octocat",
    workspace: "acme",
    now: new Date("2026-12-01T10:05:00Z"),
    texts: { body: "hello" },
  };

  it("passes the caller's own pending plan with its text resent", () => {
    expect(checkApplyPreconditions(ok)).toBeNull();
    expect(checkApplyPreconditions({ ...ok, login: "OCTOCAT", workspace: "Acme" })).toBeNull();
  });

  it("answers another login's or workspace's plan as not found (404), a plan not pending (409), an expired one (410)", () => {
    // Exactly as a missing plan: a plan id is computable from public facts, so a 403 would say the plan exists.
    const missing = { code: "not_found", status: 404, message: `no plan ${p.plan_id}: make the plan first` };
    expect(checkApplyPreconditions({ ...ok, login: "hubot" })).toEqual(missing);
    expect(checkApplyPreconditions({ ...ok, workspace: "globex" })).toEqual(missing);
    expect(checkApplyPreconditions({ ...ok, plan: { ...p, state: "applied" } })).toMatchObject({
      code: "plan_not_pending",
      status: 409,
    });
    const late = new Date("2026-12-01T10:15:00Z");
    expect(isExpired(p, late)).toBe(true);
    expect(isExpired(p, new Date("2026-12-01T10:14:59Z"))).toBe(false);
    expect(checkApplyPreconditions({ ...ok, now: late })).toMatchObject({ code: "plan_expired", status: 410 });
    expect(isExpired({ expires_at: "not a time" }, NOW)).toBe(true);
  });

  it("checks the login before anything else", () => {
    expect(checkApplyPreconditions({ ...ok, login: "hubot", now: new Date("2027-01-01T00:00:00Z") })?.code).toBe(
      "not_found",
    );
  });

  it("refuses text that differs, is missing or was not planned", () => {
    expect(checkApplyPreconditions({ ...ok, texts: { body: "hello!" } })).toMatchObject({
      code: "text_mismatch",
      status: 409,
    });
    expect(checkApplyPreconditions({ ...ok, texts: {} })?.code).toBe("text_mismatch");
    expect(textMismatches({}, { extra: "x" })).toEqual(["extra"]);
    expect(textMismatches(textsSha256({ a: "1", b: "2" }), { a: "1", b: "2" })).toEqual([]);
  });

  it("names every field that moved, and a target that could not be read again", () => {
    const items = [item(1), item(2, { status: "in_progress", labels: ["a", "b"] })];
    const live = {
      "acme/web/runs/1": { status: "completed", conclusion: "success", run_attempt: 2 },
      "acme/web/runs/2": { status: "in_progress", labels: ["b", "a"] },
    };
    const moved = compareObserved(items, live);
    expect(moved).toEqual([
      { key: "acme/web/runs/1", field: "conclusion", planned: "failure", observed: "success" },
      { key: "acme/web/runs/1", field: "run_attempt", planned: 1, observed: 2 },
    ]);
    expect(compareObserved([item(3)], {})).toEqual([
      { key: "acme/web/runs/3", field: "exists", planned: true, observed: false },
    ]);
    expect(compareObserved([item(1)], { "acme/web/runs/1": item(1).observed })).toEqual([]);
    const refusal = movedRefusal(moved);
    expect([refusal.code, refusal.status, refusal.moved?.length]).toEqual(["plan_moved", 409, 2]);
    expect(refusal.message).toContain("acme/web/runs/1 conclusion");
  });

  it("maps every refusal to the status packages/CONTRACTS.md gives it", () => {
    expect(REFUSAL_STATUS).toMatchObject({
      confirm_required: 400,
      unauthorized: 401,
      forbidden: 403,
      no_permission: 403,
      plan_not_yours: 403,
      lane_refused: 403,
      not_found: 404,
      plan_moved: 409,
      plan_not_pending: 409,
      write_slot_busy: 409,
      plan_expired: 410,
      misdirected: 421,
      cap_exceeded: 429,
      rate_limited: 429,
      github_error: 502,
      unavailable: 503,
    });
  });
});

describe("the run controls", () => {
  const run = (over: Partial<Run> = {}): Run => ({
    id: 42,
    name: "CI",
    display_title: "Fix the login form",
    path: ".github/workflows/ci.yml",
    workflow_id: 7,
    run_number: 12,
    run_attempt: 1,
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    branch: "fix/login",
    head_sha: "b".repeat(40),
    actor: "octocat",
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:10:00Z",
    html_url: "https://github.com/acme/web/actions/runs/42",
    ...over,
  });

  it("plans a re-run of a failed run from ids and states, with GitHub's endpoint", () => {
    const i = runPlanItem("run.rerun_failed", "acme/web", run());
    expect(i).toEqual({
      key: "acme/web/runs/42",
      target: { repo: "acme/web", kind: "run", id: 42 },
      do: true,
      observed: { status: "completed", conclusion: "failure", run_attempt: 1, head_sha: "b".repeat(40) },
      description: "Re-run the failed jobs of run #12 (id 42) in acme/web (attempt 1, concluded failure)",
      request: { method: "POST", path: "/repos/acme/web/actions/runs/42/rerun-failed-jobs" },
      number: 12,
    });
    expect(JSON.stringify(i)).not.toContain("Fix the login form");
    expect(RUN_ACTIONS["run.rerun_failed"].okStatuses).toEqual([201]);
  });

  it("re-runs failed jobs only where GitHub does: failure, cancelled or timed out, completed, within 30 days", () => {
    expect([...RERUNNABLE_CONCLUSIONS]).toEqual(["failure", "cancelled", "timed_out"]);
    const at = new Date("2026-12-31T09:00:00Z");
    for (const conclusion of ["failure", "cancelled", "timed_out"]) {
      expect(rerunRefusal(run({ conclusion }), at), conclusion).toBeNull();
    }
    // A run that failed to start ran no job: there is no failed job to re-run.
    const startup = runPlanItem("run.rerun_failed", "acme/web", run({ conclusion: "startup_failure" }), at);
    expect([startup.do, startup.skip]).toEqual([
      false,
      "it failed to start (startup_failure): no job ran, so there is no failed job to re-run",
    ]);
    // GitHub re-runs a run up to 30 days after it was created; at 30 days and a minute it refuses.
    expect(rerunRefusal(run({ created_at: "2026-12-01T09:00:00Z" }), at)).toBeNull();
    const late = new Date("2026-12-31T09:01:00Z");
    expect(runPlanItem("run.rerun_failed", "acme/web", run(), late).skip).toBe(
      "started 30 days ago: GitHub re-runs a run only within 30 days",
    );
    expect(runPlanNote("run.rerun_failed", "acme/web", run(), late)).toBeNull();
    // No clock (a frozen demo world) or no creation time: the age is left for GitHub to judge.
    expect(runPlanItem("run.rerun_failed", "acme/web", run(), null).do).toBe(true);
    expect(rerunRefusal(run({ created_at: "" }), late)).toBeNull();
    expect(REFUSAL_STATUS.github_refused).toBe(422);
  });

  it("skips what has nothing to do: a running or green run for a re-run, a finished run for a cancel", () => {
    expect(runPlanItem("run.rerun_failed", "acme/web", run({ status: "in_progress", conclusion: null })).do).toBe(
      false,
    );
    expect(runPlanItem("run.rerun_failed", "acme/web", run({ conclusion: "success" })).skip).toContain("no failed job");
    expect(runPlanItem("run.cancel", "acme/web", run()).skip).toContain("already completed");
    const cancel = runPlanItem("run.cancel", "acme/web", run({ status: "queued", conclusion: null }));
    expect([cancel.do, cancel.request?.path]).toEqual([true, "/repos/acme/web/actions/runs/42/cancel"]);
    expect(RUN_ACTIONS["run.cancel"].okStatuses).toEqual([202]);
  });

  it("names a run by its number with its id second, as the button and the jobs panel do", () => {
    expect(runPlanItem("run.cancel", "acme/web", run({ status: "queued", conclusion: null })).description).toBe(
      "Cancel run #12 (id 42) in acme/web (queued, attempt 1)",
    );
    expect(runName({ id: 42, run_number: 12 })).toBe("run #12 (id 42)");
    // A run without a number is named by its id alone, and the item carries none.
    const bare = runPlanItem("run.cancel", "acme/web", { ...run({ status: "queued" }), run_number: 0 });
    expect([bare.description.startsWith("Cancel run 42 in"), bare.number]).toEqual([true, undefined]);
  });

  it("checks a renamed caller of a lane by its source at the run's head commit (I7)", () => {
    const source =
      "on: workflow_dispatch\njobs:\n  go:\n    uses: bamr87/githubai/.github/workflows/claude-implement.yml@main\n";
    const caller = run({ path: ".github/workflows/ai-implement.yml", event: "workflow_dispatch" });
    const refused = runPlanItem("run.rerun_failed", "acme/web", { ...caller, source });
    expect([refused.do, refused.skip]).toEqual([false, expect.stringContaining("calls a Claude lane")]);
    expect(runPlanNote("run.rerun_failed", "acme/web", { ...caller, source })).toBeNull();
    // Unread: a file that is no lane by its name is allowed, and the plan records why.
    const unread = { ...caller, source: null };
    expect(runPlanItem("run.rerun_failed", "acme/web", unread).do).toBe(true);
    expect(runPlanNote("run.rerun_failed", "acme/web", unread)).toMatch(
      /^run #12 \(id 42\) in acme\/web: ai-implement\.yml could not be read .* calls no Claude lane/,
    );
    // Read and harmless: allowed, nothing to record.
    const safe = { ...caller, source: "on: workflow_dispatch\njobs:\n  t:\n    runs-on: ubuntu-latest\n" };
    expect([
      runPlanItem("run.rerun_failed", "acme/web", safe).do,
      runPlanNote("run.rerun_failed", "acme/web", safe),
    ]).toEqual([true, null]);
    // A cancel never dispatches anything: no note.
    expect(runPlanNote("run.cancel", "acme/web", { ...unread, status: "queued", conclusion: null })).toBeNull();
  });

  it("never re-runs a directly dispatched lane run", () => {
    const lane = run({ path: ".github/workflows/claude-implement.yml", event: "workflow_dispatch" });
    const i = runPlanItem("run.rerun_failed", "acme/web", lane);
    expect([i.do, i.skip]).toEqual([false, expect.stringContaining("Claude lane")]);
    expect(runPlanItem("run.rerun_failed", "acme/web", { ...lane, event: "issues" }).do).toBe(true);
    expect(runPlanItem("run.cancel", "acme/web", { ...lane, status: "in_progress", conclusion: null }).do).toBe(true);
  });

  it("refuses a repository or id that could walk a path", () => {
    expect(() => runPlanItem("run.cancel", "acme/..", run())).toThrow();
    expect(() => runPlanItem("run.cancel", "acme/web/x", run())).toThrow();
    expect(() => runPlanItem("run.cancel", "acme/web", run({ id: -1 }))).toThrow();
  });

  it("summarises a plan by counts", () => {
    const items = [
      runPlanItem("run.cancel", "acme/web", run({ status: "queued" })),
      runPlanItem("run.cancel", "acme/web", run({ id: 43 })),
    ];
    expect(runPlanSummary("run.cancel", items)).toEqual({
      title: "Cancel runs",
      description: "Cancel 1 run; 1 skipped",
    });
    const p = plan({ action: "run.cancel", items, ...runPlanSummary("run.cancel", items) });
    expect(p.counts).toEqual({ do: 1, skip: 1 });
  });
});
