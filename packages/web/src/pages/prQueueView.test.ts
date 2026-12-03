// prQueueView.ts decides what the PR queue page offers: a group's button plans only the pull requests its action
// applies to and never more than one plan holds, it is off with the server's reason when the action is off, a merge
// and an answer have no bulk button at all, and the address bar's filters pick rows the way the server's do.
// Ported from the hub's tools/console/web/src/pages/prQueueView.test.ts with the de-fleeted names
// (maintainer, gate-label, acme).

import { describe, expect, it } from "vitest";
import type { PrAction, PrDecision, PrGroup, PrQueue, PrRow } from "../api/types";
import {
  ageText,
  answerText,
  asView,
  byKey,
  type Filters,
  filterRows,
  greenDrafts,
  groupOffer,
  leftItems,
  NO_FILTERS,
  offerFor,
  openQuestions,
  owedByAuthor,
  PLAN_CAP,
  readyCandidates,
  rowsOf,
  shortKey,
  standingText,
  WHO_LABEL,
  WHO_ORDER,
} from "./prQueueView";

function row(n: number, more: Partial<PrRow> = {}): PrRow {
  return {
    key: `acme/app#${n}`,
    repo: "acme/app",
    number: n,
    title: `change ${n}`,
    url: `https://github.com/acme/app/pull/${n}`,
    author: "octo",
    bot: false,
    draft: false,
    private: false,
    labels: [],
    kinds: [],
    read: true,
    applies: ["comment", "ask"],
    checks: {
      state: "green",
      rollup: null,
      total: 1,
      superseded: 0,
      failing: [],
      cancelled: [],
      pending: [],
      action_required: [],
      green: 1,
      skipped: 0,
      false_red: false,
    },
    check_runs: [],
    gate: { gated: false, reason: "no gate holds it" },
    auto_merge: { ok: true, why: "ok" },
    next: { who: "maintainer", action: "add the claude:auto-merge label", why: "ok", act: "auto-merge" },
    readiness: {
      verdict: "ready",
      left: 0,
      merge: "auto-merge",
      items: [{ key: "ci", state: "done", text: "1 check passes" }],
    },
    label: { state: "not-needed" },
    comment: { state: "none" },
    flags: [],
    group: "auto-merge",
    ...more,
  };
}

const action = (id: PrAction["id"], more: Partial<PrAction> = {}): PrAction => ({
  id,
  title: id,
  writes: "x",
  governed: "the workspace policy",
  enabled: true,
  why: "on",
  spend: false,
  reversible: true,
  standing: false,
  ...more,
});

const doc = (actions: PrAction[]): Pick<PrQueue, "actions"> => ({ actions });

const group = (more: Partial<PrGroup>): PrGroup => ({
  id: "mark-ready",
  title: "Green drafts to mark ready",
  who: "agent",
  act: "ready",
  hint: "",
  count: 0,
  keys: [],
  parts: [],
  standing: false,
  ...more,
});

describe("a group offers one plan", () => {
  const drafts = [1, 2, 3].map((n) => row(n, { draft: true, applies: ["ready", "comment"], group: "mark-ready" }));
  const rows = byKey([...drafts, row(4)]);

  it("for the pull requests its action applies to", () => {
    const offer = groupOffer(
      group({ keys: [...drafts.map((r) => r.key), "acme/app#4", "acme/gone#9"] }),
      doc([action("ready")]),
      rows,
    );
    expect(offer).toMatchObject({
      action: "ready",
      label: "Plan: mark 3 ready",
      over: 0,
      standing: false,
      spend: false,
    });
    expect(offer?.keys).toEqual(drafts.map((r) => r.key));
    expect(offer?.blocked).toBeUndefined();
  });

  it("holds no more than one plan does, and says how many are left", () => {
    const many = Array.from({ length: PLAN_CAP + 7 }, (_, i) => row(100 + i, { applies: ["gate-label"] }));
    const offer = offerFor(
      "gate-label",
      many.map((r) => r.key),
      doc([action("gate-label")]),
      byKey(many),
    );
    expect(offer?.keys).toHaveLength(PLAN_CAP);
    expect(offer?.over).toBe(7);
    expect(offer?.label).toBe(`Plan: add the gate label to ${PLAN_CAP}`);
  });

  it("is off with the server's reason when the action is off, or when nothing applies", () => {
    const off = offerFor(
      "agent",
      drafts.map((r) => r.key),
      doc([action("agent", { enabled: false, why: "off: the workspace policy turns agents off", spend: true })]),
      byKey(drafts.map((r) => ({ ...r, applies: ["agent"] }))),
    );
    expect(off).toMatchObject({ blocked: "off: the workspace policy turns agents off", spend: true });
    expect(offerFor("ready", ["acme/app#4"], doc([action("ready")]), rows)?.blocked).toBe("nothing here it applies to");
  });

  it("says when an agent may apply it without a confirm", () => {
    expect(
      offerFor(
        "ready",
        drafts.map((r) => r.key),
        doc([action("ready", { standing: true })]),
        rows,
      )?.standing,
    ).toBe(true);
  });

  it("never for a merge, an answer, or a group with no action", () => {
    const d = doc([action("decide"), action("ready")]);
    expect(groupOffer(group({ id: "decide", act: null, keys: ["acme/app#4"] }), d, rows)).toBeNull();
    expect(offerFor("merge", ["acme/app#4"], d, rows)).toBeNull();
    expect(offerFor("close", ["acme/app#4"], d, rows)).toBeNull();
    expect(offerFor("decide", ["acme/app#4"], d, rows)).toBeNull();
    expect(offerFor("ready", [], doc([]), rows)).toBeNull();
  });
});

describe("rows", () => {
  it("are picked by key in the given order, a closed one left out", () => {
    const rows = byKey([row(1), row(2)]);
    expect(rowsOf(["acme/app#2", "acme/app#9", "acme/app#1"], rows).map((r) => r.number)).toEqual([2, 1]);
    expect(shortKey("acme/app#2")).toBe("app#2");
    expect(shortKey("acme-labs/acme-labs.com#101")).toBe("acme-labs.com#101");
  });

  it("say what is left before they merge, the held gate aside", () => {
    const r = row(1, {
      readiness: {
        verdict: "not-ready",
        left: 2,
        merge: "maintainer",
        items: [
          { key: "ci", state: "done", text: "ok" },
          { key: "gate", state: "held", text: "held for the maintainer", who: "maintainer" },
          { key: "label", state: "todo", text: "no gate label", who: "agent", act: "gate-label" },
          { key: "threads", state: "todo", text: "2 unresolved review threads", who: "author" },
          { key: "review", state: "note", text: "no review" },
        ],
      },
    });
    expect(leftItems(r).map((i) => i.key)).toEqual(["label", "threads"]);
    expect(leftItems(row(2))).toEqual([]);
  });

  it("filter the way the address bar says", () => {
    const rows = [
      row(1, {
        next: { who: "maintainer", action: "review and merge it", why: "gated", act: "merge" },
        gate: { gated: true, reason: "it changes .github/x" },
        group: "decide",
        kinds: ["release"],
        flags: ["unlabelled"],
        readiness: { verdict: "not-ready", left: 1, merge: null, items: [] },
        labels: ["autorelease: pending"],
      }),
      row(2, { repo: "acme/other", key: "acme/other#2", head: "chore/kit" }),
      row(3),
    ];
    const pick = (f: Partial<Filters>) => filterRows(rows, { ...NO_FILTERS, ...f }).map((r) => r.number);
    expect(pick({})).toEqual([1, 2, 3]);
    // Rows the auto-merge lane may take are the maintainer's to hand over, so who and group tell them apart.
    expect(pick({ who: "maintainer" })).toEqual([1, 2, 3]);
    expect(pick({ who: "agent" })).toEqual([]);
    expect(pick({ group: "auto-merge" })).toEqual([2, 3]);
    expect(pick({ gate: "ungated" })).toEqual([2, 3]);
    expect(pick({ group: "decide" })).toEqual([1]);
    expect(pick({ kind: "release", flag: "unlabelled", verdict: "not-ready" })).toEqual([1]);
    expect(pick({ repo: "acme/other" })).toEqual([2]);
    expect(pick({ batch: "chore/kit" })).toEqual([2]);
    expect(pick({ q: "AUTORELEASE" })).toEqual([1]);
    expect(pick({ q: ".github/x" })).toEqual([1]);
    expect(pick({ group: "decide", who: "agent" })).toEqual([]);
  });
});

describe("questions", () => {
  const asked: PrDecision = {
    id: "flag-or-not",
    question: "Flag or not?",
    open: true,
    suggested: "A",
    options: [
      { key: "A", text: "Behind a flag", chosen: false },
      { key: "B", text: "On for everyone", chosen: false },
    ],
  };
  const answered: PrDecision = {
    ...asked,
    open: false,
    decided: { choice: "B", by: "the maintainer", at: "2026-11-30" },
  };

  it("that are open are listed with their pull request", () => {
    const found = openQuestions([row(1, { decisions: [asked, answered] }), row(2), row(3, { decisions: [answered] })]);
    expect(found.map((f) => [f.row.number, f.decision.id])).toEqual([[1, "flag-or-not"]]);
  });

  it("show their answer and how it was given", () => {
    expect(answerText(answered)).toBe("B. On for everyone (the maintainer, 2026-11-30)");
    expect(answerText({ ...asked, open: false, decided: { choice: "A", via: "checkbox" } })).toBe(
      "A. Behind a flag (ticked on GitHub)",
    );
    expect(answerText(asked)).toBe("");
  });
});

describe("small things", () => {
  it("age reads as words", () => {
    expect([ageText(0), ageText(1), ageText(12), ageText(undefined)]).toEqual(["today", "1 day", "12 days", ""]);
  });

  it("an unknown view is the decide view", () => {
    expect([asView("all"), asView("plans"), asView("decide"), asView("nonsense"), asView(null)]).toEqual([
      "all",
      "plans",
      "decide",
      "decide",
      "decide",
    ]);
  });

  it("auto-apply says what it allows, or that nothing is written until you confirm", () => {
    expect(standingText({ standing: { enabled: false, actions: ["ready"], per_hour: 200, why: "off" } })).toBe(
      "Auto-apply is off: nothing is written to GitHub until you confirm it.",
    );
    expect(standingText({ standing: { enabled: true, actions: ["ready", "rerun"], per_hour: 200, why: "on" } })).toBe(
      "Auto-apply is on: an agent may apply ready, rerun without asking you, at most 200 changes an hour, each one in the audit log.",
    );
  });

  it("who moves next is you, an agent, CI or the author, in that order, in plain words", () => {
    expect(WHO_ORDER).toEqual(["maintainer", "agent", "ci", "author"]);
    expect(WHO_ORDER.map((w) => WHO_LABEL[w])).toEqual(["You", "An agent", "CI", "Author"]);
    // The hub's "loop" is not a githubai value: a conflict is the author's, a wait is CI's.
    expect(Object.keys(WHO_LABEL).sort()).toEqual(["agent", "author", "ci", "maintainer"]);
  });

  it("no roadmap phase, requirement id or hub term reaches the page's words", () => {
    const words = [
      standingText({ standing: { enabled: false, actions: [], per_hour: 1, why: "" } }),
      standingText({ standing: { enabled: true, actions: ["ready"], per_hour: 1, why: "" } }),
      ...Object.values(WHO_LABEL),
    ].join(" ");
    expect(words).not.toMatch(/\bP\d\b|\bN?FR\d+|standing approval|review gate|false red|\bloop\b|keys v1/i);
  });
});

describe("the author's group: green drafts and what they owe", () => {
  const draftItems = (tasks: string[]): PrRow["readiness"] => ({
    verdict: "not-ready",
    left: 1 + tasks.length,
    merge: null,
    items: [
      { key: "ci", state: "done", text: "15 checks pass" },
      { key: "state", state: "todo", text: "still a draft", who: "author", act: "ready" },
      { key: "gate", state: "held", text: "held for the maintainer", who: "maintainer" },
      ...tasks.map((t) => ({ key: "tasks", state: "todo" as const, text: t, who: "author" as const })),
    ],
  });
  const author = {
    who: "author" as const,
    action: "finish the draft, then mark it ready",
    why: "a green draft that is not finished: its title says so",
  };
  // A green draft held by one unticked task; another green, "[WIP]" in its title.
  const tasked = row(1057, {
    draft: true,
    group: "author",
    applies: ["ready"],
    next: { ...author, why: "a green draft that is not finished: 1 task(s) in its description are unticked" },
    readiness: draftItems(["1 unticked task(s) in the description: Manual verification completed"]),
  });
  const wip = row(1004, {
    draft: true,
    title: "[WIP] fix",
    group: "author",
    applies: ["ready"],
    next: author,
    readiness: draftItems([]),
  });
  const red = row(9, {
    draft: true,
    group: "author",
    applies: ["ready"],
    checks: { ...row(9).checks, state: "failing", failing: ["ci"] },
  });

  it("keeps the drafts whose checks pass", () => {
    expect(greenDrafts([tasked, wip, red, row(3)]).map((r) => r.number)).toEqual([1057, 1004]);
  });

  it("says what the author owes: the unticked tasks, else the reason the queue gave", () => {
    expect(owedByAuthor(tasked)).toEqual(["1 unticked task(s) in the description: Manual verification completed"]);
    expect(owedByAuthor(wip)).toEqual(["a green draft that is not finished: its title says so"]);
    expect(owedByAuthor(row(3))).toEqual([]);
  });

  it('offers "mark ready" for a draft held by checklist items, never for one whose title says it is unfinished', () => {
    expect(readyCandidates([tasked, wip, red]).map((r) => r.number)).toEqual([1057]);
    const offer = offerFor(
      "ready",
      readyCandidates([tasked, wip]).map((r) => r.key),
      doc([action("ready")]),
      byKey([tasked, wip]),
    );
    expect(offer).toMatchObject({ action: "ready", keys: ["acme/app#1057"], label: "Plan: mark 1 ready" });
  });
});
