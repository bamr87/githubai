import { describe, expect, it } from "vitest";
import {
  AuditRowSchema,
  BridgeInboundSchema,
  ErrorBodySchema,
  NwoSchema,
  PLAN_ACTIONS,
  PlanApplyRequestSchema,
  PlanCreateRequestSchema,
  PlanSchema,
  PlanViewSchema,
  PR_ACTIONS,
  PR_NEXT_ACTS,
  type PrRow,
  PrRowSchema,
  PrWhoSchema,
  RunSchema,
  SCHEMA_IDS,
  SessionSchema,
  ViaSchema,
} from "../src/schemas";

const sha = "a".repeat(64);

/** A row in the shape the hub's prqueue.row() writes, with the documented renames applied. */
function row(over: Partial<PrRow> = {}): PrRow {
  return {
    key: "acme/web#12",
    repo: "acme/web",
    number: 12,
    title: "Fix the login form",
    url: "https://github.com/acme/web/pull/12",
    author: "octocat",
    bot: false,
    draft: false,
    private: false,
    labels: [],
    checks: {
      state: "green",
      rollup: "FAILURE",
      total: 1,
      superseded: 1,
      failing: [],
      cancelled: [],
      pending: [],
      action_required: [],
      green: 1,
      skipped: 0,
      false_red: true,
    },
    check_runs: [
      {
        name: "test",
        workflow: "CI",
        kind: "check",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        state: "green",
        superseded: 1,
      },
    ],
    kinds: [],
    gate: { gated: true, reason: "its author (octocat) is not on the trusted list" },
    auto_merge: { ok: false, why: "its author (octocat) is not on the trusted list" },
    next: { who: "maintainer", action: "review and merge it", why: "gated", act: "merge" },
    read: true,
    label: { state: "not-needed" },
    comment: { state: "none" },
    flags: ["no-comment"],
    readiness: {
      verdict: "ready",
      left: 0,
      merge: "maintainer",
      items: [{ key: "gate", state: "held", text: "held for the maintainer", who: "maintainer" }],
    },
    group: "decide",
    applies: ["comment", "gate-label", "ask"],
    ...over,
  };
}

describe("schemas", () => {
  it("accepts a PR row in the hub's shape after the documented renames", () => {
    expect(PrRowSchema.parse(row())).toEqual(row());
  });

  it("refuses the hub's fleet spellings: `amr` and `needs-amr` are renamed", () => {
    expect(PrRowSchema.safeParse(row({ next: { who: "amr" as never, action: "x", why: "y" } })).success).toBe(false);
    expect(PrRowSchema.safeParse(row({ applies: ["needs-amr" as never] })).success).toBe(false);
  });

  it("has no hub `loop` mover: a wait is CI's and a conflict its author's", () => {
    expect(PrWhoSchema.options).toEqual(["maintainer", "agent", "author", "ci"]);
    expect(PrRowSchema.safeParse(row({ next: { who: "loop" as never, action: "wait", why: "x" } })).success).toBe(
      false,
    );
  });

  it("records how a write authenticated, never a surface a client names", () => {
    expect(ViaSchema.options).toEqual(["vscode", "key", "bearer", "demo"]);
    for (const claimed of ["web", "cli", "api", "mcp"])
      expect(ViaSchema.safeParse(claimed).success, claimed).toBe(false);
  });

  it("keeps merge and close out of every action list: they are only `next.act` hints", () => {
    for (const forbidden of ["merge", "close"]) {
      expect(PR_ACTIONS as readonly string[]).not.toContain(forbidden);
      expect(PLAN_ACTIONS as readonly string[]).not.toContain(forbidden);
      expect(PR_NEXT_ACTS as readonly string[]).toContain(forbidden);
    }
  });

  it("validates owner/name", () => {
    expect(NwoSchema.safeParse("acme/web").success).toBe(true);
    expect(NwoSchema.safeParse("acme").success).toBe(false);
    expect(NwoSchema.safeParse("-acme/web").success).toBe(false);
    expect(NwoSchema.safeParse("acme/web/extra").success).toBe(false);
  });

  it("leaves GitHub-owned values open: an unknown run status still parses", () => {
    const run = {
      id: 1,
      name: "CI",
      display_title: "Fix",
      path: ".github/workflows/ci.yml",
      workflow_id: 2,
      run_number: 3,
      run_attempt: 1,
      event: "push",
      status: "a_status_github_adds_later",
      conclusion: null,
      branch: "main",
      head_sha: "abc",
      actor: "octocat",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      html_url: "https://github.com/acme/web/actions/runs/1",
    };
    expect(RunSchema.parse(run).status).toBe("a_status_github_adds_later");
  });

  it("stores plans without display text and previews them with it", () => {
    const plan = {
      schema: SCHEMA_IDS.plan,
      plan_id: "0123456789abcdef",
      action: "run.rerun_failed",
      title: "Re-run failed jobs",
      description: "Re-run the failed jobs of 1 run",
      workspace: "acme",
      created_by: "octocat",
      created_at: "2026-12-01T00:00:00Z",
      expires_at: "2026-12-01T00:15:00Z",
      via: "key",
      state: "pending",
      items: [
        {
          key: "acme/web/runs/1",
          target: { repo: "acme/web", kind: "run", id: 1 },
          do: true,
          observed: { status: "completed", conclusion: "failure", run_attempt: 1 },
          description: "Re-run the failed jobs of run 1 (attempt 1, concluded failure)",
          request: { method: "POST", path: "/repos/acme/web/actions/runs/1/rerun-failed-jobs" },
        },
      ],
      counts: { do: 1, skip: 0 },
      params: {},
      texts_sha256: { body: sha },
      warnings: [],
    } as const;
    const stored = PlanSchema.parse(plan);
    expect(stored.items[0]).not.toHaveProperty("display");
    const view = PlanViewSchema.parse({
      ...plan,
      items: [{ ...plan.items[0], display: { title: "Fix the login form" } }],
      can_apply: { ok: true, why: "push permission" },
    });
    expect(view.items[0]?.display?.title).toBe("Fix the login form");
  });

  it("caps a plan at 50 targets and requires a literal confirm to apply", () => {
    const target = { repo: "acme/web", kind: "run", id: 1 } as const;
    const create = (n: number) => ({ action: "run.cancel", workspace: "acme", targets: Array(n).fill(target) });
    expect(PlanCreateRequestSchema.safeParse(create(50)).success).toBe(true);
    expect(PlanCreateRequestSchema.safeParse(create(51)).success).toBe(false);
    expect(PlanCreateRequestSchema.safeParse(create(0)).success).toBe(false);
    expect(PlanApplyRequestSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(PlanApplyRequestSchema.safeParse({ confirm: "yes" }).success).toBe(false);
    expect(PlanApplyRequestSchema.safeParse({}).success).toBe(false);
  });

  it("describes a 409 with what moved", () => {
    const body = {
      error: {
        code: "plan_moved",
        message: "The run changed since the plan was made",
        status: 409,
        moved: [{ key: "acme/web/runs/1", field: "status", planned: "completed", observed: "in_progress" }],
      },
    };
    expect(ErrorBodySchema.parse(body).error.moved?.[0]?.field).toBe("status");
  });

  it("holds digests, not text, on audit rows", () => {
    const audit = {
      id: "a1",
      at: "2026-12-01T00:01:00Z",
      login: "octocat",
      workspace: "acme",
      via: "vscode",
      action: "run.cancel",
      plan_id: "0123456789abcdef",
      repo: "acme/web",
      target: "acme/web/runs/1",
      outcome: "ok",
      status: 202,
      error: null,
      texts_sha256: { body: sha },
    };
    expect(AuditRowSchema.parse(audit).texts_sha256?.body).toBe(sha);
    expect(AuditRowSchema.safeParse({ ...audit, texts_sha256: { body: "plain text" } }).success).toBe(false);
  });

  it("has no field that can hold a token on the session document", () => {
    const keys = Object.keys(SessionSchema.shape).concat(Object.keys(SessionSchema.shape.token.shape));
    expect(keys.filter((k) => /token$|secret|password|key$/i.test(k) && k !== "token")).toEqual([]);
    expect(Object.keys(SessionSchema.shape.token.shape).sort()).toEqual(["kind", "scopes", "source"]);
  });

  it("parses bridge requests and refuses unknown message types", () => {
    expect(
      BridgeInboundSchema.parse({ type: "githubai.request", id: "1", method: "GET", path: "/api/v1/session" }).type,
    ).toBe("githubai.request");
    expect(BridgeInboundSchema.safeParse({ type: "githubai.token", id: "1" }).success).toBe(false);
  });
});
