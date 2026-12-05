/**
 * The PR queue's model, de-fleeted: the hub's cases (tools/test_fleetcore_prqueue.py, tools/test_fleetcore_prdecide.py
 * QueueTests, tools/test_check_rollup.py) rewritten for the fictional `acme` organization under githubai's own
 * policies, plus what changes when the policy is the default one (no gate label, no trusted person).
 */
import { describe, expect, it } from "vitest";
import {
  applies,
  build,
  checksSummary,
  collapseChecks,
  currentRows,
  DEFAULT_POLICY,
  gateOf,
  gateVerdict,
  majorBump,
  mergeMethod,
  PR_ACTIONS,
  type PrDecision,
  type PrDetail,
  PrQueueBuildSchema,
  type PrRecord,
  type PrTasks,
  parseTriage,
  policyOf,
  readinessOf,
  row,
  settleNext,
  standingOk,
  tasksOf,
  trustedAuthor,
  trustOf,
} from "../src";

const NOW = new Date("2026-11-15T12:00:00Z");
/** A team's policy: one trusted person, a gate label, a locked repo and an automation a person reviews. */
const POLICY = policyOf({
  markers: { maintainer_names: ["Sam"] },
  gate: { labels: ["needs-review"], never_merge: ["acme/locked"] },
  trust: { people: ["octocat"], bots: ["github-actions[bot]", "dependabot[bot]"] },
  readiness: {
    hold_labels: ["human-review"],
    reviewed_loops: [{ head_prefix: "nightly-loop/", label: "nightly-loop", why: "a person reviews the nightly loop" }],
  },
});

function check(
  name: string,
  conclusion: string | null,
  at: string,
  opts: { workflow?: string; status?: string; id?: number } = {},
) {
  return {
    __typename: "CheckRun",
    name,
    status: opts.status ?? "COMPLETED",
    conclusion,
    completedAt: at,
    startedAt: at,
    checkSuite: {
      workflowRun: { databaseId: opts.id ?? 1, event: "pull_request", workflow: { name: opts.workflow ?? "CI" } },
    },
  };
}

function rec(over: Partial<PrRecord> = {}): PrRecord {
  return {
    id: "PR_1",
    repo: "acme/web",
    number: 7,
    title: "docs: fix a typo",
    url: "https://github.com/acme/web/pull/7",
    author: "octocat",
    bot: false,
    labels: [],
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-14T00:00:00Z",
    draft: false,
    head: "docs/typo",
    base: "main",
    enrich: { checks: "SUCCESS", mergeable: "MERGEABLE", merge_state: "CLEAN" },
    ...over,
  };
}

function detail(over: Partial<PrDetail> = {}): PrDetail {
  return {
    read: true,
    head_sha: "a".repeat(40),
    mergeable: "MERGEABLE",
    merge_state: "CLEAN",
    review: null,
    repo: { merge_commit: true, squash: true, rebase: false, private: false, default_branch: "main" },
    files: [{ path: "docs/guide.md", change: "MODIFIED" }],
    files_total: 1,
    contexts: [check("test", "SUCCESS", "2026-11-14T01:00:00Z")],
    ...over,
  } as PrDetail;
}

const rowOf = (r = rec(), d: PrDetail = detail(), policy = POLICY) => row(r, d, policy, NOW, new Set());
const states = (items: { key: string; state: string }[]) => Object.fromEntries(items.map((i) => [i.key, i.state]));
const GATED = [{ path: ".github/workflows/ci.yml", change: "MODIFIED" }];

function question(over: Partial<PrDecision> = {}): PrDecision {
  return {
    id: "ship-the-importer",
    question: "Ship the importer behind a flag?",
    options: [
      { key: "A", text: "Behind a flag", chosen: false },
      { key: "B", text: "On for everyone", chosen: false },
    ],
    open: true,
    asked_by: "an agent",
    ...over,
  };
}

describe("checks", () => {
  it("reads a cancelled run a later success superseded as green, and GitHub's red as false", () => {
    const rows = collapseChecks([
      check("test", "CANCELLED", "2026-11-14T01:00:00Z", { id: 1 }),
      check("test", "CANCELLED", "2026-11-14T01:01:00Z", { id: 2 }),
      check("test", "SUCCESS", "2026-11-14T01:05:00Z", { id: 3 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "green", superseded: 2, run_id: 3 });
    const s = checksSummary(rows, "FAILURE");
    expect([s.state, s.false_red]).toEqual(["green", true]);
  });

  it("still counts an earlier failure", () => {
    const rows = collapseChecks([
      check("test", "FAILURE", "2026-11-14T01:00:00Z"),
      check("test", "SUCCESS", "2026-11-14T02:00:00Z"),
    ]);
    const s = checksSummary(rows, "FAILURE");
    expect([s.state, s.false_red, s.failing]).toEqual(["failing", false, ["CI / test (an earlier run)"]]);
  });

  it("keeps a success followed by a cancellation cancelled, and one job name in two workflows apart", () => {
    expect(
      checksSummary(
        collapseChecks([
          check("t", "SUCCESS", "2026-11-14T01:00:00Z"),
          check("t", "CANCELLED", "2026-11-14T02:00:00Z"),
        ]),
      ).state,
    ).toBe("cancelled");
    const two = collapseChecks([
      check("build", "FAILURE", "2026-11-14T01:00:00Z", { workflow: "CI" }),
      check("build", "SUCCESS", "2026-11-14T02:00:00Z", { workflow: "Docs" }),
    ]);
    expect([two.length, checksSummary(two).state]).toEqual([2, "failing"]);
  });

  it("reads status contexts and the gh shape, and leaves the readiness report's own status out", () => {
    const rows = collapseChecks([
      { __typename: "StatusContext", context: "ci/legacy", state: "PENDING", createdAt: "2026-11-14T01:00:00Z" },
      {
        name: "lint",
        workflowName: "CI",
        status: "IN_PROGRESS",
        conclusion: "",
        startedAt: "2026-11-14T01:00:00Z",
        completedAt: "0001-01-01T00:00:00Z",
        detailsUrl: "https://github.com/acme/web/actions/runs/42/job/9",
      },
      { __typename: "StatusContext", context: "Merge readiness", state: "FAILURE" },
    ]);
    expect(new Set(rows.map((r) => r.state))).toEqual(new Set(["pending"]));
    expect(rows.find((r) => r.name === "lint")).toMatchObject({ workflow: "CI", run_id: 42 });
    expect(rows.map((r) => r.name)).not.toContain("Merge readiness");
  });

  it("calls no checks none and all skipped skipped", () => {
    expect(checksSummary([]).state).toBe("none");
    expect(checksSummary(collapseChecks([check("x", "SKIPPED", "2026-11-14T01:00:00Z")])).state).toBe("skipped");
  });

  it("never reads a first page of checks green under a red rollup, nor claims a superseded red it did not see", () => {
    // 101 checks read of 130, a cancelled run a later one superseded among them, the failing check past them, and
    // GitHub's rollup FAILURE.
    const greens = Array.from({ length: 99 }, (_, i) => check(`job-${i}`, "SUCCESS", "2026-11-14T01:00:00Z"));
    const e2e = [check("e2e", "CANCELLED", "2026-11-14T00:50:00Z"), check("e2e", "SUCCESS", "2026-11-14T00:55:00Z")];
    const first = [...e2e, ...greens] as PrDetail["contexts"];
    const page = detail({ contexts: first, rollup: "FAILURE", contexts_complete: false, contexts_total: 130 });
    const r = rowOf(rec(), page);
    expect(r.checks).toMatchObject({
      state: "failing",
      false_red: false,
      incomplete: true,
      contexts_read: 101,
      contexts_total: 130,
    });
    expect(r.checks.failing).toEqual(["29 check(s) past the 101 read (GitHub's rollup: FAILURE)"]);
    expect(r.readiness.verdict).toBe("not-ready");
    expect(r.readiness.items.find((i) => i.key === "ci")).toMatchObject({ state: "todo", who: "agent" });
    expect(JSON.stringify(r.readiness)).not.toContain("superseded");
    expect([r.next.act, r.group]).toEqual(["agent", "fix-checks"]);
    expect(r.auto_merge.ok).toBe(false);
    // The same first page with every check read is the superseded-cancellation case, and only then.
    const whole = rowOf(rec(), detail({ contexts: first, rollup: "FAILURE", contexts_complete: true }));
    expect([whole.checks.state, whole.checks.false_red, whole.checks.incomplete]).toEqual(["green", true, undefined]);
  });

  it("takes GitHub's rollup as the floor of checks it did not read", () => {
    const greens = [check("a", "SUCCESS", "2026-11-14T01:00:00Z")] as PrDetail["contexts"];
    // A record whose list read said nothing of the checks: the detail's rollup is all there is.
    const bare = rec({ enrich: { mergeable: "MERGEABLE", merge_state: "CLEAN" } });
    const at = (rollup: string | null) =>
      rowOf(bare, detail({ contexts: greens, rollup, contexts_complete: false, contexts_total: 150 }));
    expect([at("PENDING").checks.state, at(null).checks.state, at("ERROR").checks.state]).toEqual([
      "pending",
      "pending",
      "failing",
    ]);
    expect(at("PENDING").checks.pending).toEqual(["149 check(s) past the 1 read (GitHub's rollup: PENDING)"]);
    expect(at("PENDING").auto_merge.ok).toBe(false);
    // GitHub's own rollup over every check passes: green, said as GitHub's, and nothing is claimed superseded.
    const ok = at("SUCCESS");
    expect([ok.checks.state, ok.checks.false_red, ok.readiness.verdict]).toEqual(["green", false, "ready"]);
    expect(ok.readiness.items.find((i) => i.key === "ci")?.text).toBe(
      "GitHub's rollup says every check on the head commit passes (1 of 150 read here)",
    );
    // A summary asked without the read's extent (the hub's records) is as before.
    expect(checksSummary(collapseChecks(greens), "FAILURE")).toMatchObject({ state: "green", false_red: true });
  });

  it("sets aside only a cancellation a later run of the same check superseded", () => {
    const cancelled = { ...check("e", "CANCELLED", "2026-11-14T05:31:38Z"), workflowName: "Evidence" };
    const passed = { ...check("e", "SUCCESS", "2026-11-14T05:31:43Z"), workflowName: "Evidence" };
    expect(currentRows([cancelled, passed])).toEqual([[passed], [cancelled]]);
    const failed = { ...cancelled, conclusion: "FAILURE" };
    expect(currentRows([failed, passed])[1]).toEqual([]);
  });
});

describe("the review gate", () => {
  it("lets a docs change by a trusted person through and holds a gated path, label or locked repo", () => {
    expect(gateOf(rec(), detail(), POLICY).gated).toBe(false);
    const path = gateOf(rec(), detail({ files: GATED }), POLICY);
    expect([path.gated, path.reason]).toEqual([
      true,
      "it changes .github/workflows/ci.yml, which a maintainer must review",
    ]);
    expect(gateOf(rec({ labels: ["Needs-Review"] }), detail(), POLICY)).toEqual({
      gated: true,
      reason: "labelled needs-review",
    });
    expect(gateOf(rec({ repo: "ACME/Locked" }), detail(), POLICY).gated).toBe(true);
    expect(gateOf(rec(), {}, POLICY).gated).toBe(true);
    expect(gateOf(rec(), detail({ files_total: 140 }), POLICY).gated).toBe(true);
  });

  it("asks the gate alone: a draft with red checks is not gated for that", () => {
    const red = detail({ contexts: [check("test", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] });
    expect(gateOf(rec({ draft: true }), red, POLICY).gated).toBe(false);
  });

  it("holds an untrusted author and a major or unstated Dependabot bump", () => {
    expect(gateOf(rec({ author: "stranger" }), detail(), POLICY).reason).toBe(
      "its author (stranger) is not on the trusted list",
    );
    const bump = (title: string) => gateOf(rec({ author: "dependabot[bot]", bot: true, title }), detail(), POLICY);
    expect(bump("Bump react from 18.3.1 to 19.0.0").reason).toBe("a major Dependabot bump");
    expect(bump("Bump the npm group with 4 updates").gated).toBe(true);
    expect(bump("Bump react from 19.0.0 to 19.0.1").gated).toBe(false);
  });

  it("keeps people and bots apart", () => {
    const who = trustOf(POLICY);
    expect(trustedAuthor("OctoCat", false, who)).toBe(true);
    expect(trustedAuthor("octocat", true, who)).toBe(false);
    expect(trustedAuthor("octocat[bot]", false, who)).toBe(false);
    expect(trustedAuthor("github-actions", false, who)).toBe(false);
    for (const login of ["app/github-actions", "github-actions[bot]", "app/dependabot", "dependabot[bot]"]) {
      expect(trustedAuthor(login, true, who), login).toBe(true);
    }
  });

  it("reads a major bump the way semver does under 0.x", () => {
    expect(majorBump("bump x from 1.2.3 to 1.3.0")).toBe(false);
    expect(majorBump("bump x from 1.2.3 to 2.0.0")).toBe(true);
    expect(majorBump("bump x from 0.2.3 to 0.3.0")).toBe(true);
    expect(majorBump("update requirement from >=2.14.1 to >=2.15")).toBe(false);
    expect(majorBump("bump the npm group with 4 updates")).toBeNull();
  });

  it("answers the live verdict only on what GitHub says now", () => {
    const live = {
      state: "OPEN",
      isDraft: false,
      title: "fix",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      reviewDecision: null,
      headRefName: "fix/x",
      baseRefName: "main",
      labels: [],
      files: [{ path: "src/a.ts", changeType: "MODIFIED" }],
      statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }],
      author: { login: "octocat", is_bot: false },
    };
    const facts = { allow_merge_commit: true, default_branch: "main", private: false };
    const who = trustOf(POLICY);
    expect(gateVerdict(live, POLICY, who, "acme/web", facts)).toBeNull();
    expect(gateVerdict({ ...live, state: "MERGED" }, POLICY, who, "acme/web", facts)).toEqual(["gone", "it is merged"]);
    expect(gateVerdict({ ...live, labels: null }, POLICY, who, "acme/web", facts)?.[0]).toBe("maintainer");
    // The auto-merge lane's own defaults take a private repo; a policy can keep the lane out of one.
    expect(gateVerdict(live, POLICY, who, "acme/web", { ...facts, private: null })).toBeNull();
    const publicOnly = policyOf({ auto_merge: { private_repos: false } }, POLICY);
    expect(gateVerdict(live, publicOnly, who, "acme/web", { ...facts, private: null })?.[1]).toBe(
      "a private repo, or one whose visibility could not be read: the policy keeps the auto-merge lane out of private repos",
    );
    expect(
      gateVerdict({ ...live, files: [{ path: "a.md", changeType: "RENAMED" }] }, POLICY, who, "acme/web", facts)?.[1],
    ).toContain("came from");
    expect(gateVerdict({ ...live, mergeable: "CONFLICTING" }, POLICY, who, "acme/web", facts)?.[0]).toBe("resolve");
  });

  it("decides auto-merge eligibility by the policy's merge methods and the merge method by what the repo allows", () => {
    const squash = detail({ repo: { merge_commit: false, squash: true, private: false, default_branch: "main" } });
    expect(rowOf(rec(), detail()).auto_merge.ok).toBe(true);
    // Any method the repository allows, by default; a policy that names merge commits only holds a squash-only repo.
    expect(rowOf(rec(), squash).auto_merge.ok).toBe(true);
    const mergeOnly = policyOf({ auto_merge: { methods: ["merge"] } }, POLICY);
    expect(rowOf(rec(), squash, mergeOnly).auto_merge).toEqual({
      ok: false,
      why: "this repo allows none of the merge methods the policy gives the auto-merge lane (merge commit)",
    });
    const unread = detail({ repo: { private: false, default_branch: "main" } });
    expect(rowOf(rec(), unread).auto_merge.why).toBe("this repo's merge settings could not be read");
    expect([mergeMethod(squash.repo), mergeMethod(detail().repo), mergeMethod({})]).toEqual(["squash", "merge", null]);
  });
});

describe("who moves it next", () => {
  const nxt = (r: PrRecord, d: PrDetail) => rowOf(r, d).next;

  it("follows the rules in order", () => {
    expect(nxt(rec(), {}).who).toBe("ci");
    expect(nxt(rec({ draft: true }), detail()).act).toBe("ready");
    expect(nxt(rec({ draft: true, updated_at: "2026-10-01T00:00:00Z" }), detail()).act).toBe("close");
    expect(nxt(rec(), detail({ mergeable: "CONFLICTING" }))).toEqual({
      who: "author",
      action: "resolve the conflict",
      why: "conflicts with its base",
    });
    const red = detail({ contexts: [check("v", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] });
    expect(nxt(rec(), red).act).toBe("agent");
    const cancelled = detail({ contexts: [check("v", "CANCELLED", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] });
    expect(nxt(rec(), cancelled).act).toBe("rerun");
    expect(nxt(rec(), detail({ merge_state: "BEHIND" })).act).toBe("update-branch");
    expect(nxt(rec(), detail({ review: "CHANGES_REQUESTED" }))).toEqual({
      who: "author",
      action: "address the review comments",
      why: "changes were requested",
    });
    const gated = nxt(rec({ labels: ["needs-review"] }), detail());
    expect([gated.who, gated.act, gated.command]).toEqual([
      "maintainer",
      "merge",
      "gh pr merge 7 --repo acme/web --merge",
    ]);
    expect(nxt(rec(), detail())).toEqual({
      who: "maintainer",
      action: "add the claude:auto-merge label to hand it to the auto-merge lane",
      why:
        "every gate a machine can read has passed: the repository's auto-merge lane reviews it, and GitHub merges it " +
        "once the required checks pass",
      act: "auto-merge",
    });
  });

  it("asks for a CI run on a pull request GitHub's own token opened, naming no fleet token", () => {
    const n = nxt(rec({ author: "app/github-actions", bot: true }), detail({ contexts: [] }));
    expect(n.who).toBe("maintainer");
    expect(n.action).toBe("make CI run: push to it with a token that triggers workflows, or close and reopen it");
  });

  it("puts an open question before anything else, and an answered one stops nothing", () => {
    const red = [check("v", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"];
    const r = rowOf(rec(), detail({ decisions: [question()], contexts: red }));
    expect([r.next.who, r.next.act, r.group]).toEqual(["maintainer", "decide", "questions"]);
    expect(r.next.action).toContain("Ship the importer");
    const item = r.readiness.items.find((i) => i.key === "decision");
    expect([item?.state, item?.who, item?.act]).toEqual(["todo", "maintainer", "decide"]);
    const answered = rowOf(rec(), detail({ decisions: [question({ open: false, decided: { choice: "A" } })] }));
    expect(answered.next.act).not.toBe("decide");
    expect(answered.readiness.items.find((i) => i.key === "decision")?.text).toContain("answered A");
  });

  it("leaves a draft that says it is not finished with its author", () => {
    for (const r of [
      rowOf(rec({ draft: true, title: "[WIP] fix the fixture tests" })),
      rowOf(
        rec({ draft: true }),
        detail({ tasks: { total: 3, done: 1, open: 2, options: 0, items: ["a", "b"], ci_open: false } }),
      ),
    ]) {
      expect([r.next.who, r.next.act, r.group]).toEqual(["author", undefined, "author"]);
    }
    expect(rowOf(rec({ draft: true })).group).toBe("mark-ready");
  });
});

describe("the queue document", () => {
  it("finds fan-out batches, kinds and counts", () => {
    const recs = [0, 1, 2].map((i) =>
      rec({ id: `PR_${i}`, repo: `acme/r${i}`, number: i + 1, head: "chore/agent-context-kit" }),
    );
    recs.push(
      rec({
        id: "PR_d",
        repo: "acme/r9",
        number: 9,
        author: "dependabot[bot]",
        bot: true,
        head: "dependabot/npm/x",
        title: "Bump x from 1.2.0 to 1.2.1",
        labels: ["security"],
      }),
      rec({ id: "PR_e", repo: "acme/r8", number: 9, head: "dependabot/npm/x" }),
    );
    const details = Object.fromEntries(
      recs.slice(0, 3).map((r) => [r.id, detail({ files: [{ path: "CLAUDE.md", change: "MODIFIED" }] })]),
    );
    const doc = build(recs, details, POLICY, NOW);
    expect(doc.schema).toBe("githubai.prs/v1");
    expect(doc.batches.map((b) => [b.head, b.count])).toEqual([["chore/agent-context-kit", 3]]);
    const r0 = doc.rows.find((r) => r.key === "acme/r0#1");
    expect(r0?.kinds).toEqual(expect.arrayContaining(["batch", "harness"]));
    const dep = doc.rows.find((r) => r.key === "acme/r9#9");
    expect(dep?.kinds).toEqual(expect.arrayContaining(["dependabot", "security"]));
    expect(dep?.kinds).not.toContain("batch");
    expect([doc.counts.total, doc.counts.unread]).toEqual([5, 2]);
    expect(Object.values(doc.counts.who).reduce((a, b) => a + b, 0)).toBe(5);
  });

  it("groups every row once, in order, with the decide parts and one cause for one failure", () => {
    const red = detail({
      contexts: [check("build", "FAILURE", "2026-11-14T01:00:00Z", { workflow: "CI" })] as PrDetail["contexts"],
    });
    const records = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      rec({
        id: `PR_${n}`,
        number: n,
        draft: n === 2,
        ...(n === 7 ? { head: "release-please--branches--main", title: "chore: release 1.2.0" } : {}),
      }),
    );
    const details: Record<string, PrDetail> = {
      PR_1: detail(),
      PR_2: detail(),
      PR_3: detail({ files: GATED }),
      PR_4: red,
      PR_5: red,
      PR_6: detail({ decisions: [question()] }),
      PR_7: detail(),
    };
    const doc = build(records, details, POLICY, NOW);
    const by = Object.fromEntries(doc.groups.map((g) => [g.id, g]));
    expect(by.questions?.keys).toEqual(["acme/web#6"]);
    expect(by["mark-ready"]?.keys).toEqual(["acme/web#2"]);
    expect(by["auto-merge"]?.keys).toEqual(["acme/web#1"]);
    expect(Object.fromEntries((by.decide?.parts ?? []).map((p) => [p.id, p.keys]))).toEqual({
      release: ["acme/web#7"],
      other: ["acme/web#3"],
    });
    expect(by["fix-checks"]?.parts.map((p) => [p.count, p.title])).toEqual([[2, "web: CI / build"]]);
    expect(doc.groups.flatMap((g) => g.keys).sort()).toEqual(doc.rows.map((r) => r.key).sort());
    expect(doc.counts.decisions).toEqual({ open: 1, total: 1 });
  });

  it("sends a conflict to its author and a running check to CI, never to a hub loop", () => {
    const running = detail({
      contexts: [check("v", null, "2026-11-14T01:00:00Z", { status: "IN_PROGRESS" })] as PrDetail["contexts"],
    });
    const records = [1, 2, 3].map((n) => rec({ id: `PR_${n}`, number: n, draft: n === 3 }));
    const doc = build(
      records,
      {
        PR_1: detail({ mergeable: "CONFLICTING" }),
        PR_2: running,
        PR_3: detail({ mergeable: "CONFLICTING" }),
      },
      POLICY,
      NOW,
    );
    const by = Object.fromEntries(doc.groups.map((g) => [g.id, g]));
    expect([by.conflicts?.who, by.conflicts?.keys]).toEqual(["author", ["acme/web#1"]]);
    expect([by.waiting?.who, by.waiting?.keys]).toEqual(["ci", ["acme/web#2"]]);
    // A draft in conflict is still an unfinished draft: its author's, in that group.
    expect(by.author?.keys).toEqual(["acme/web#3"]);
    const conflict = doc.rows.find((r) => r.key === "acme/web#1");
    expect(conflict?.readiness.items.find((i) => i.key === "base")).toMatchObject({ state: "todo", who: "author" });
    expect(doc.counts.who).toEqual({ maintainer: 0, agent: 0, author: 2, ci: 1 });
    expect(JSON.stringify(doc)).not.toContain('"loop"');
  });

  it("puts requested changes with green checks under their author, not under failing checks", () => {
    const doc = build([rec({ id: "PR_1", number: 1 })], { PR_1: detail({ review: "CHANGES_REQUESTED" }) }, POLICY, NOW);
    const row = doc.rows[0];
    expect(row?.checks.state).toBe("green");
    expect(row?.next).toEqual({ who: "author", action: "address the review comments", why: "changes were requested" });
    expect(row?.group).toBe("author");
    expect(doc.groups.map((g) => g.id)).toEqual(["author"]);
    expect(doc.groups[0]?.hint).toContain("changes a reviewer requested");
    // The hand-off to an agent still applies to it: requested changes are work an agent can propose.
    expect(row?.applies).toContain("agent");
  });

  it("names a cancelled run's re-run as an agent's, not a machine's", () => {
    const cancelled = detail({ contexts: [check("v", "CANCELLED", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] });
    const item = rowOf(rec(), cancelled).readiness.items.find((i) => i.key === "ci");
    expect([item?.who, item?.act]).toEqual(["agent", "rerun"]);
  });

  it("names the gate-label work and what blocks it", () => {
    const has = detail({ files: GATED, repo: { ...detail().repo, gate_label: true } });
    const lacks = detail({ files: GATED, repo: { ...detail().repo, gate_label: false } });
    const doc = build(
      [rec({ id: "PR_1", number: 1 }), rec({ id: "PR_2", number: 2, repo: "acme/other" })],
      { PR_1: has, PR_2: lacks },
      POLICY,
      NOW,
    );
    const label = doc.hygiene.find((h) => h.id === "label");
    expect([label?.act, label?.keys, label?.standing, label?.title]).toEqual([
      "gate-label",
      ["acme/web#1"],
      false,
      "Gated, with no needs-review label",
    ]);
    expect(label?.blocked).toMatchObject({ count: 1, repos: ["acme/other"] });
  });

  it("never lists merge or close as an action, and keeps standing approval off", () => {
    const doc = build([rec()], { PR_1: detail() }, POLICY, NOW);
    expect(doc.actions.map((a) => a.id)).toEqual([...PR_ACTIONS]);
    expect(doc.actions.every((a) => !a.enabled && !a.standing)).toBe(true);
    expect(doc.standing.enabled).toBe(false);
    for (const action of PR_ACTIONS) expect(standingOk(action, POLICY)[0]).toBe(false);
    expect(standingOk("decide", POLICY)[1]).toContain("the maintainer's own");
    expect(doc.rows[0]?.applies).not.toContain("merge");
  });

  it("is a valid githubai.prs/v1 document for every kind of row", () => {
    const red = detail({ contexts: [check("b", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] });
    const triage = {
      body: "**Next action:** An agent fixes it.\n<!-- githubai:pr-triage -->",
      url: "u",
      updated_at: "x",
    };
    const records = [1, 2, 3, 4, 5, 6].map((n) => rec({ id: `PR_${n}`, number: n, draft: n === 2 }));
    const doc = build(
      records,
      {
        PR_1: detail(),
        PR_2: detail({ tasks: tasksOf("- [ ] a\n- [x] b") }),
        PR_3: detail({ files: GATED, triage }),
        PR_4: red,
        PR_5: detail({ decisions: [question()] }),
      },
      POLICY,
      NOW,
    );
    expect(PrQueueBuildSchema.parse(doc)).toEqual(doc);
    expect(doc.counts.unread).toBe(1);
  });
});

describe("what a pull request says about itself", () => {
  const BODY =
    "## Type Of Change\n\n- [ ] Bug fix\n- [x] New feature\n- [ ] Breaking change\n\n## Verification\n\n" +
    "- [x] Docs updated\n- [ ] **CI is green**: tests, lint and build\n* [ ] `Backlog of record` is updated\n";

  it("counts tasks as GitHub does and sets the template's options aside", () => {
    const t = tasksOf(BODY) as PrTasks;
    expect([t.total, t.done, t.open, t.options]).toEqual([6, 2, 2, 2]);
    expect(t.items).toEqual(["CI is green: tests, lint and build", "Backlog of record is updated"]);
    expect(t.ci_open).toBe(true);
    expect(tasksOf("no checkbox here")).toBeNull();
    expect(tasksOf(null)).toBeNull();
    expect(tasksOf("- [x] done\r\n- [X] also done\r\n")?.open).toBe(0);
  });

  it("reads the triage comment under githubai's marker as a hint, never under the hub's", () => {
    const body =
      "**Next action:** Sam decides the guard policy, then merges.\nQuestion: should it drop out? If yes: " +
      "`gh pr merge 830 --repo acme/web --merge`.\n\n<sub>Triage.</sub>\n<!-- githubai:pr-triage -->";
    const t = parseTriage(body, POLICY);
    expect(t).toEqual({
      next_action: "Sam decides the guard policy, then merges.",
      question: "should it drop out? If yes: `gh pr merge 830 --repo acme/web --merge`.",
      commands: ["gh pr merge 830 --repo acme/web --merge"],
      who_hint: "maintainer",
    });
    expect(parseTriage(body, DEFAULT_POLICY)?.who_hint).toBeUndefined();
    expect(parseTriage(body.replace("githubai:", "fleet:"), POLICY)).toBeNull();
    const r = rowOf(rec(), detail({ triage: { body, url: "u" } }));
    expect([r.triage?.url, r.next.who, r.next.act]).toEqual(["u", "maintainer", "auto-merge"]);
  });

  it("flags a gated pull request without the gate label, and only when the policy has one", () => {
    const gated = detail({ files: GATED, repo: { merge_commit: true, gate_label: false } });
    const r = rowOf(rec(), gated);
    expect([r.gate.gated, r.label]).toEqual([true, { state: "missing", repo_has_label: false }]);
    expect(r.flags).toContain("unlabelled");
    expect(rowOf(rec({ labels: ["needs-review"] }), gated).label.state).toBe("labelled");
    expect(rowOf(rec(), detail()).label).toEqual({ state: "not-needed" });
    const plain = rowOf(rec(), gated, DEFAULT_POLICY);
    expect([plain.label.state, plain.flags.includes("unlabelled"), plain.applies.includes("gate-label")]).toEqual([
      "not-needed",
      false,
      false,
    ]);
  });

  it("judges the comment by facts alone", () => {
    expect(rowOf().comment).toEqual({ state: "none" });
    const written = {
      body: "**Next action:** Sam merges it.\n`gh pr ready 7 --repo acme/web && gh pr merge 7 --repo acme/web --merge`\n<!-- githubai:pr-triage -->",
      updated_at: "2026-11-14T02:00:00Z",
    };
    expect(rowOf(rec({ draft: true }), detail({ triage: written, head_at: "2026-11-13T00:00:00Z" })).comment).toEqual({
      state: "current",
    });
    const moved = rowOf(rec(), detail({ triage: written, head_at: "2026-11-15T00:00:00Z", mergeable: "CONFLICTING" }));
    expect(moved.comment).toEqual({
      state: "stale",
      why: [
        "commits were pushed after it was written",
        "it says mark it ready; it is ready",
        "it says merge; the pull request conflicts with its base",
      ],
    });
    expect(moved.flags).toContain("stale-comment");
  });

  it("flags open tasks, and a CI task contradicted only by green checks; an unread row carries no flag", () => {
    const r = rowOf(rec(), detail({ tasks: tasksOf(BODY) }));
    expect(r.flags).toEqual(expect.arrayContaining(["open-tasks", "tasks-contradict"]));
    const red = rowOf(
      rec(),
      detail({
        tasks: tasksOf(BODY),
        contexts: [check("t", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"],
      }),
    );
    expect(red.flags).toContain("open-tasks");
    expect(red.flags).not.toContain("tasks-contradict");
    expect(rowOf(rec(), {}).flags).toEqual([]);
  });
});

describe("merge readiness", () => {
  it("calls an ungated green pull request ready for the auto-merge lane", () => {
    const rd = rowOf().readiness;
    expect([rd.verdict, rd.left, rd.merge]).toEqual(["ready", 0, "auto-merge"]);
    expect(states(rd.items)).toEqual({ ci: "done", base: "done", state: "done", gate: "done", review: "note" });
  });

  it("holds the gate and never calls it work", () => {
    const rd = rowOf(rec({ labels: ["needs-review"] }), detail({ files: GATED })).readiness;
    expect([rd.verdict, rd.merge, states(rd.items).gate, states(rd.items).label]).toEqual([
      "ready",
      "maintainer",
      "held",
      "done",
    ]);
    const missing = rowOf(rec(), detail({ files: GATED, repo: { merge_commit: true, gate_label: false } })).readiness;
    const label = missing.items.find((i) => i.key === "label");
    expect([missing.verdict, label?.state, label?.who, label?.act]).toEqual([
      "not-ready",
      "todo",
      "agent",
      "gate-label",
    ]);
    expect(label?.text).toBe("gated, but it carries no needs-review label; the repo has no such label yet");
  });

  it("tells work from waiting", () => {
    const red = rowOf(
      rec(),
      detail({ contexts: [check("t", "FAILURE", "2026-11-14T01:00:00Z")] as PrDetail["contexts"] }),
    ).readiness;
    expect([red.verdict, red.items.find((i) => i.key === "ci")?.who]).toEqual(["not-ready", "agent"]);
    const running = rowOf(
      rec(),
      detail({
        contexts: [check("t", null, "2026-11-14T01:00:00Z", { status: "IN_PROGRESS" })] as PrDetail["contexts"],
      }),
    ).readiness;
    expect([running.verdict, running.left, states(running.items).ci]).toEqual(["waiting", 0, "wait"]);
    expect(states(rowOf(rec(), detail({ mergeable: "UNKNOWN" })).readiness.items).base).toBe("wait");
    expect(rowOf(rec(), {}).readiness).toEqual({
      verdict: "waiting",
      left: 0,
      merge: null,
      items: [{ key: "read", state: "wait", text: "its checks and files have not been read yet" }],
    });
  });

  it("leaves a hold label, a squash-only repo and a reviewed automation with a person", () => {
    const held = rowOf(rec({ labels: ["human-review"] })).readiness;
    expect([held.verdict, held.merge, states(held.items).hold]).toEqual(["ready", "maintainer", "held"]);
    const gatedHold = rowOf(rec({ labels: ["do-not-merge"] }));
    expect([gatedHold.gate.reason, states(gatedHold.readiness.items).hold]).toEqual(["labelled do-not-merge", "held"]);
    const squashOnly = detail({ repo: { merge_commit: false, squash: true, private: false, default_branch: "main" } });
    // The lane's default takes any method the repository allows; a policy that names merge commits only holds it.
    expect(states(rowOf(rec(), squashOnly).readiness.items).method).toBeUndefined();
    const squash = rowOf(rec(), squashOnly, policyOf({ auto_merge: { methods: ["merge"] } }, POLICY));
    expect([squash.readiness.merge, states(squash.readiness.items).method, squash.next.who, squash.group]).toEqual([
      "maintainer",
      "held",
      "maintainer",
      "decide",
    ]);
    expect(squash.readiness.items.find((i) => i.key === "method")?.text).toBe(
      "the repo allows only squash merges, and the policy lets the auto-merge lane use only merge-commit merges",
    );
    const loop = rowOf(rec({ head: "nightly-loop/20261130" }));
    expect([states(loop.readiness.items).loop, loop.next.why]).toEqual(["held", "a person reviews the nightly loop"]);
  });

  it("offers an agent the merge only when nothing is left", () => {
    const threads = rowOf(rec(), detail({ unresolved_threads: 2 }));
    expect([threads.next.who, threads.group, threads.next.why]).toEqual([
      "author",
      "author",
      "2 unresolved review thread(s)",
    ]);
    const tasks = rowOf(
      rec(),
      detail({ tasks: { total: 3, done: 2, open: 1, options: 0, items: ["Manual check"], ci_open: false } }),
    );
    expect([tasks.next.who, tasks.next.action]).toEqual([
      "author",
      "tick or remove the unticked tasks in the description",
    ]);
  });

  it("settles on a wait item and never merges what readiness did not check", () => {
    const merge = { who: "maintainer", action: "add the label", act: "auto-merge", why: "ok" } as const;
    expect(
      settleNext({
        next: merge,
        readiness: {
          verdict: "waiting",
          merge: "auto-merge",
          items: [{ key: "base", state: "wait", text: "computing" }],
        },
      }),
    ).toEqual({ who: "ci", action: "wait", why: "computing" });
    expect(settleNext({ next: merge, readiness: { verdict: "ready", merge: "auto-merge", items: [] } })).toBe(merge);
    expect(settleNext({ key: "acme/web#7", next: merge })).toEqual({
      who: "ci",
      action: "read its merge readiness",
      why: "the row carries no readiness verdict",
    });
    const other = { who: "maintainer", action: "review and merge it", act: "merge", why: "gated" } as const;
    expect(settleNext({ next: other, readiness: {} })).toBe(other);
  });

  it("proves an unticked CI claim only with green checks, and leaves manual work with the author", () => {
    const body = "- [x] Docs updated\n- [ ] **CI is green**\n- [ ] Manual check on a phone\n- [ ] Bug fix\n";
    const item = rowOf(rec(), detail({ tasks: tasksOf(body) })).readiness.items.find((i) => i.key === "tasks");
    expect([item?.state, item?.text]).toEqual([
      "todo",
      "1 unticked task(s) in the description: Manual check on a phone",
    ]);
    const only = rowOf(rec(), detail({ tasks: tasksOf("- [x] Docs\n- [ ] **CI is green**: tests\n") })).readiness;
    expect([only.verdict, states(only.items).tasks]).toEqual(["ready", "done"]);
    const skipped = detail({
      tasks: tasksOf("- [ ] **CI is green**\n"),
      contexts: [check("t", "SKIPPED", "2026-11-14T01:00:00Z")] as PrDetail["contexts"],
    });
    expect(states(rowOf(rec(), skipped).readiness.items).tasks).toBe("todo");
  });

  it("reads the review decision", () => {
    const review = (r: string) => states(rowOf(rec(), detail({ review: r })).readiness.items).review;
    expect([review("CHANGES_REQUESTED"), review("REVIEW_REQUIRED"), review("APPROVED")]).toEqual([
      "todo",
      "wait",
      "done",
    ]);
  });

  it("is a pure function of a row and the policy", () => {
    const r = rowOf();
    expect(readinessOf(r, POLICY)).toEqual(r.readiness);
  });
});

describe("the default policy (any repository)", () => {
  it("holds every human author and lets a minor Dependabot or Renovate bump through", () => {
    expect(gateOf(rec(), detail(), DEFAULT_POLICY).reason).toBe("its author (octocat) is not on the trusted list");
    const dep = rec({ author: "dependabot[bot]", bot: true, title: "Bump vite from 8.4.0 to 8.4.1" });
    expect(gateOf(dep, detail(), DEFAULT_POLICY).gated).toBe(false);
    expect(rowOf(dep, detail(), DEFAULT_POLICY).kinds).toContain("dependabot");
    expect(gateOf(rec({ author: "renovate[bot]", bot: true }), detail(), DEFAULT_POLICY).gated).toBe(false);
  });

  it("gates workflow changes, holds the default hold labels and marks AI-harness changes", () => {
    const wf = detail({ files: [{ path: ".github/workflows/release.yml", change: "MODIFIED" }] });
    expect(gateOf(rec({ author: "renovate[bot]", bot: true }), wf, DEFAULT_POLICY).gated).toBe(true);
    expect(
      gateOf(rec({ author: "renovate[bot]", bot: true, labels: ["claude:needs-human"] }), detail(), DEFAULT_POLICY)
        .reason,
    ).toBe("labelled claude:needs-human");
    const harness = rowOf(rec(), detail({ files: [{ path: "AGENTS.md", change: "MODIFIED" }] }), DEFAULT_POLICY);
    expect(harness.kinds).toContain("harness");
  });

  it("cannot be opened by a policy file: gated paths and hold labels only grow", () => {
    const p = policyOf({ gate: { paths: [], hold_labels: [] }, readiness: { hold_labels: [] } });
    expect(p.gate.paths).toEqual(DEFAULT_POLICY.gate.paths);
    expect(p.gate.hold_labels).toEqual(DEFAULT_POLICY.gate.hold_labels);
    expect(p.readiness.hold_labels).toEqual(DEFAULT_POLICY.readiness.hold_labels);
    expect(policyOf({ gate: { release_heads: [] } }).gate.release_heads).toEqual(["release-please--"]);
    expect(() => policyOf({ gate: { paths: ["("] } })).toThrow();
    expect(() => policyOf({ standing: { enabled: true as never } })).toThrow();
  });

  it("offers the repository's own auto-merge lane, never an agent's merge, with every rule from the policy", () => {
    // A green Dependabot patch bump in a public repository that allows only squash merges (the lane's own default).
    const dep = rec({ author: "dependabot[bot]", bot: true, title: "Bump lodash from 4.17.20 to 4.17.21" });
    const squashOnly = detail({ repo: { merge_commit: false, squash: true, private: false, default_branch: "main" } });
    const doc = build([{ ...dep, id: "PR_1" }], { PR_1: squashOnly }, DEFAULT_POLICY, NOW);
    const r = doc.rows[0];
    expect([r?.auto_merge.ok, r?.next.who, r?.next.act, r?.group, r?.readiness.merge]).toEqual([
      true,
      "maintainer",
      "auto-merge",
      "auto-merge",
      "auto-merge",
    ]);
    expect(r?.next.action).toBe("add the claude:auto-merge label to hand it to the auto-merge lane");
    expect(doc.groups[0]).toMatchObject({
      id: "auto-merge",
      who: "maintainer",
      title: "Eligible for the auto-merge lane",
    });
    expect(doc.counts.auto_mergeable).toBe(1);
    // No text says an agent merges anything (constitution § 4).
    expect(JSON.stringify(doc)).not.toMatch(
      /agent (?:may )?merges?\b|an agent merges|merge commit, after a live recheck/i,
    );
    // A private repository and a branch other than the default are the lane's to take, unless the policy says not.
    const priv = detail({ repo: { merge_commit: true, private: true, default_branch: "main" } });
    expect(rowOf(dep, priv, DEFAULT_POLICY).auto_merge.ok).toBe(true);
    expect(rowOf({ ...dep, base: "release/1.x" }, detail(), DEFAULT_POLICY).auto_merge.ok).toBe(true);
    const strict = policyOf({ auto_merge: { private_repos: false, default_branch_only: true } });
    expect(rowOf(dep, priv, strict).auto_merge.ok).toBe(false);
    expect(rowOf({ ...dep, base: "release/1.x" }, detail(), strict).auto_merge.why).toBe(
      "it targets release/1.x, not the repo's default branch",
    );
  });

  it("takes a person's pull request the maintainer labelled for the lane, and says the lane has it", () => {
    const person = rec({ author: "octocat" });
    expect(gateOf(person, detail(), DEFAULT_POLICY).gated).toBe(true);
    const labelled = rec({ author: "octocat", labels: ["Claude:Auto-Merge"] });
    expect(gateOf(labelled, detail(), DEFAULT_POLICY).gated).toBe(false);
    const r = rowOf(labelled, detail(), DEFAULT_POLICY);
    expect([r.next.who, r.next.act, r.next.action, r.group]).toEqual([
      "maintainer",
      "auto-merge",
      "let the auto-merge lane finish, or merge it on GitHub",
      "auto-merge",
    ]);
    expect(r.next.why).toContain("it carries the claude:auto-merge label");
    // A policy with no lane label has no label path, and says so in its next step.
    const noLabel = policyOf({ auto_merge: { label: "" } });
    expect(gateOf(labelled, detail(), noLabel).gated).toBe(true);
    const dep = rec({ author: "renovate[bot]", bot: true });
    expect(rowOf(dep, detail(), noLabel).next.action).toBe("merge it, or let the repository's auto-merge lane take it");
    // The hold labels, the gate and a major bump still hold a labelled pull request.
    const held = rec({ author: "octocat", labels: ["claude:auto-merge", "do-not-merge"] });
    expect(gateOf(held, detail(), DEFAULT_POLICY).reason).toBe("labelled do-not-merge");
  });

  it("counts where each bulk action would apply, without the hub's actions", () => {
    const r = rowOf(rec({ draft: true }), detail({ merge_state: "BEHIND" }), DEFAULT_POLICY);
    expect(applies("ready", r, DEFAULT_POLICY)[0]).toBe(true);
    expect(applies("update-branch", r, DEFAULT_POLICY)[0]).toBe(true);
    expect(applies("gate-label", r, DEFAULT_POLICY)).toEqual([false, "the policy names no gate label"]);
    expect(applies("merge", r, DEFAULT_POLICY)[0]).toBe(false);
    expect(applies("close", r, DEFAULT_POLICY)[0]).toBe(false);
  });
});
