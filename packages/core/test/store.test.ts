/**
 * The memory store and the JSONL audit sink: plans by login, workspace and state; one write slot per workspace; the
 * hourly count; audit paging; bounds; copies on every read and write; and audit lines that hold the schema's fields
 * only.
 */
import { type AuditRow, buildPlan, type Plan } from "@bamr87/githubai-engine";
import { describe, expect, it } from "vitest";
import { auditLine, jsonlAuditSink, memoryStore, parseAuditJsonl, REDACTED } from "../src/index";

const NOW = new Date("2026-12-02T10:00:00Z");

function plan(id: number, opts: { login?: string; workspace?: string; at?: Date } = {}): Plan {
  return buildPlan({
    action: "run.cancel",
    title: "Cancel runs",
    description: "Cancel 1 run",
    workspace: opts.workspace ?? "acme",
    createdBy: opts.login ?? "octo",
    via: "key",
    now: opts.at ?? NOW,
    items: [
      {
        key: `acme/web/runs/${id}`,
        target: { repo: "acme/web", kind: "run", id },
        do: true,
        observed: { status: "in_progress" },
        description: `Cancel run ${id}`,
      },
    ],
  });
}

function row(n: number, opts: Partial<AuditRow> = {}): AuditRow {
  return {
    id: `row-${n}`,
    at: new Date(NOW.getTime() - n * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    login: "octo",
    workspace: "acme",
    via: "key",
    action: "run.cancel",
    plan_id: "0123456789abcdef",
    repo: "acme/web",
    target: `acme/web/runs/${n}`,
    outcome: "ok",
    status: 202,
    error: null,
    ...opts,
  };
}

describe("memoryStore", () => {
  it("plans: put, get, list by login (any case), workspace and state, newest first", async () => {
    const store = memoryStore();
    await store.putPlan(plan(1, { at: new Date(NOW.getTime() - 60_000) }));
    await store.putPlan(plan(2));
    await store.putPlan(plan(3, { login: "Other" }));
    await store.putPlan(plan(4, { workspace: "acme-labs" }));
    const mine = await store.listPlans({ login: "OCTO" });
    expect(mine.map((p) => p.items[0]?.target.id)).toEqual([2, 4, 1]);
    expect((await store.listPlans({ login: "octo", workspace: "ACME" })).length).toBe(2);
    expect((await store.listPlans({ login: "octo", state: "applied" })).length).toBe(0);
    expect((await store.listPlans({ login: "octo", limit: 1 })).length).toBe(1);
    expect(await store.listPlans({ login: "" })).toEqual([]);
    expect(await store.health()).toEqual({ plans: 4, audit: 0 });
  });

  it("hands out copies: changing what was read or written does not change what is stored", async () => {
    const store = memoryStore();
    const p = plan(1);
    await store.putPlan(p);
    p.state = "applied";
    const read = await store.getPlan(p.plan_id);
    expect(read?.state).toBe("pending");
    const first = read?.items[0];
    if (first) first.do = false;
    expect((await store.getPlan(p.plan_id))?.items[0]?.do).toBe(true);
    expect(await store.getPlan("nope")).toBeNull();
  });

  it("one write slot per workspace, until released or expired", async () => {
    const store = memoryStore();
    const t = NOW.getTime();
    expect(await store.acquireWriteSlot("acme", "p1", t, 1000)).toBe(true);
    expect(await store.acquireWriteSlot("ACME", "p2", t + 10, 1000)).toBe(false);
    expect(await store.acquireWriteSlot("acme-labs", "p2", t + 10, 1000)).toBe(true);
    expect(await store.acquireWriteSlot("acme", "p1", t + 20, 1000)).toBe(true); // the holder may renew
    await store.releaseWriteSlot("acme", "p2"); // not the holder: no effect
    expect(await store.acquireWriteSlot("acme", "p2", t + 30, 1000)).toBe(false);
    expect(await store.acquireWriteSlot("acme", "p2", t + 2000, 1000)).toBe(true); // p1's slot expired
    await store.releaseWriteSlot("acme", "p2");
    expect(await store.acquireWriteSlot("acme", "p3", t + 2001, 1000)).toBe(true);
  });

  it("counts operations in a workspace since a time, refused ones included (the hourly cap bounds both)", async () => {
    const store = memoryStore();
    await store.appendAudit([
      row(1),
      row(2, { outcome: "failed", status: 500, error: "github_error" }),
      row(3, { outcome: "refused", status: null, error: "plan_moved" }),
      row(90),
      row(4, { workspace: "acme-labs" }),
    ]);
    const since = new Date(NOW.getTime() - 60 * 60_000).toISOString();
    expect(await store.countOps("ACME", since)).toBe(3);
  });

  it("audit: by login and workspace, newest first, paged by before and limit", async () => {
    const store = memoryStore();
    await store.appendAudit([row(3), row(1), row(2, { login: "other" }), row(4, { workspace: "x" })]);
    expect((await store.listAudit({})).map((r) => r.id)).toEqual(["row-1", "row-2", "row-3", "row-4"]);
    expect((await store.listAudit({ login: "OCTO" })).map((r) => r.id)).toEqual(["row-1", "row-3", "row-4"]);
    expect((await store.listAudit({ workspace: "acme", login: "octo" })).map((r) => r.id)).toEqual(["row-1", "row-3"]);
    const before = row(1).at;
    expect((await store.listAudit({ before, limit: 1 })).map((r) => r.id)).toEqual(["row-2"]);
  });

  it("stays within its bounds, dropping finished plans and the oldest rows first", async () => {
    const store = memoryStore({ maxPlans: 2, maxAudit: 3 });
    const old = plan(1, { at: new Date(NOW.getTime() - 3_600_000) });
    await store.putPlan({ ...old, state: "applied" });
    await store.putPlan(plan(2, { at: new Date(NOW.getTime() - 7_200_000) }));
    await store.putPlan(plan(3));
    const left = await store.listPlans({ login: "octo" });
    expect(left.map((p) => p.items[0]?.target.id).sort()).toEqual([2, 3]);
    await store.appendAudit([row(1), row(2), row(3), row(4), row(5)]);
    expect((await store.health()).audit).toBe(3);
  });

  it("prune drops plans expired and rows older than the cutoff", async () => {
    const store = memoryStore();
    await store.putPlan(plan(1, { at: new Date(NOW.getTime() - 3_600_000) }));
    await store.putPlan(plan(2));
    await store.appendAudit([row(1), row(100)]);
    await store.prune?.(new Date(NOW.getTime() - 30 * 60_000).toISOString());
    expect(await store.health()).toEqual({ plans: 1, audit: 1 });
  });
});

describe("the JSONL audit sink", () => {
  it("appends each batch as whole lines, in order, holding the schema's fields only", async () => {
    const lines: string[] = [];
    const sink = jsonlAuditSink(async (text) => {
      await new Promise((r) => setTimeout(r, text.includes("row-1") ? 5 : 0));
      lines.push(text);
    });
    const extra = { ...row(1), title: "a GitHub title", token: "ghp_abcdefghij0123456789" } as AuditRow;
    await Promise.all([sink.write([extra, row(2)]), sink.write([row(3)]), sink.write([])]);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.endsWith("\n")).toBe(true);
    expect(lines.join("")).not.toMatch(/a GitHub title|ghp_|"token"/);
    const back = parseAuditJsonl(`${lines.join("")}not json\n\n{"id":1}\n`);
    expect(back.rows.map((r) => r.id)).toEqual(["row-1", "row-2", "row-3"]);
    expect(back.skipped).toBe(2);
  });

  it("redacts a token shape even inside a field the schema allows", () => {
    const line = auditLine(row(1, { target: "acme/web/runs/ghp_abcdefghij0123456789" }));
    expect(line).toContain(REDACTED);
    expect(line).not.toContain("ghp_");
  });

  it("a writer that fails rejects that batch and not the next", async () => {
    let fail = true;
    const sink = jsonlAuditSink(() => {
      if (fail) {
        fail = false;
        throw new Error("disk full");
      }
    });
    await expect(sink.write([row(1)])).rejects.toThrow("disk full");
    await expect(sink.write([row(2)])).resolves.toBeUndefined();
  });
});
