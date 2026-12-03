/**
 * Merge readiness: everything that is left before a pull request merges, as an ordered list of items and one
 * verdict (`ready`, `waiting`, `not-ready`), who merges it (`maintainer`, or the repository's own `auto-merge` lane),
 * and `settleNext`, which offers the auto-merge lane only when readiness agrees that nothing is left.
 *
 * Ported from hub tools/fleetcore/prqueue.py `_names` :418, `reviewed_loop` :423, `settle_next` :438,
 * `readiness_of` :469 and `merge_method` :645, without the hub's governance-trace item (rebuild plan § 3), with the
 * hold labels, the reviewed automations, the gate label and the lane's merge methods read from the policy, and with
 * the hub's agent merge replaced by the auto-merge lane (no agent merges, constitution § 4).
 */
import type { Policy } from "../policy";
import type {
  PrChecks,
  PrDecision,
  PrItemState,
  PrNext,
  PrNextAct,
  PrReadiness,
  PrReadinessItem,
  PrRow,
  PrTasks,
  PrWho,
} from "../schemas";
import { cut, pyStr, rec, str } from "./py";
import { ciClaims, isCiClaim } from "./tasks";
import type { PrRepoFacts } from "./types";

/** The merge methods a repository allows, by its merge settings (an unread setting is left out). */
export function allowedMethods(repoFacts: PrRepoFacts | null | undefined): ("merge" | "squash" | "rebase")[] {
  const f = repoFacts ?? {};
  return [
    ...(f.merge_commit === true ? (["merge"] as const) : []),
    ...(f.squash === true ? (["squash"] as const) : []),
    ...(f.rebase === true ? (["rebase"] as const) : []),
  ];
}

/** The method the maintainer's merge uses: a merge commit where the repository allows one, else the one it allows. */
export function mergeMethod(repoFacts: PrRepoFacts | null | undefined): "merge" | "squash" | "rebase" | null {
  const f = repoFacts ?? {};
  if (f.merge_commit === true) return "merge";
  if (f.squash === true) return "squash";
  if (f.rebase === true) return "rebase";
  return null;
}

function names(list: readonly unknown[] | null | undefined, limit = 3): string {
  const all = (list ?? []).map((n) => pyStr(n));
  return all.slice(0, limit).join(", ") + (all.length > limit ? ` and ${all.length - limit} more` : "");
}

/** The fields of a row that readiness reads (everything `row()` has built before it). */
export type ReadinessInput = Pick<
  PrRow,
  "read" | "checks" | "draft" | "gate" | "label" | "labels" | "bot" | "kinds" | "merge_method" | "head"
> & {
  mergeable?: string | null | undefined;
  merge_state?: string | null | undefined;
  review?: string | null | undefined;
  review_threads?: number | null | undefined;
  tasks?: Partial<PrTasks> | null | undefined;
  decisions?: readonly PrDecision[] | null | undefined;
  /** The merge methods the repository allows (`allowedMethods`); absent: only `merge_method` is known. */
  allowed_methods?: readonly ("merge" | "squash" | "rebase")[] | null | undefined;
};

const METHOD_WORDS: Readonly<Record<string, string>> = { merge: "merge-commit", squash: "squash", rebase: "rebase" };

/** Why a person reviews this pull request by its automation's own promise (`policy.readiness.reviewed_loops`), or null. */
export function reviewedLoop(
  r: { head?: string | null; labels?: readonly string[] | null },
  policy: Policy,
): string | null {
  const head = str(r.head);
  const labels = new Set((r.labels ?? []).map((x) => pyStr(x).toLowerCase()));
  for (const loop of policy.readiness.reviewed_loops) {
    // An empty prefix or label would match every pull request, so it matches none.
    if (
      (loop.head_prefix && head.startsWith(loop.head_prefix)) ||
      (loop.label && labels.has(loop.label.toLowerCase()))
    ) {
      return loop.why;
    }
  }
  return null;
}

/**
 * What is left before this pull request merges. Every item is a fact the queue already read: the checks on the
 * head commit, the base branch, the draft state, the review gate and its label, the description's task list, the
 * review threads, the review decision and the questions asked on it. `who` names who moves a `todo` item and `act`
 * the bulk action that does it. The review gate is `held`, never `todo`: it is the maintainer's decision and not
 * work, so a gated pull request with nothing else left is `ready`, for the maintainer.
 */
export function readinessOf(r: ReadinessInput, policy: Policy): PrReadiness {
  const items: PrReadinessItem[] = [];
  const add = (key: string, state: PrItemState, text: string, who?: PrWho, act?: PrNextAct) => {
    const item: PrReadinessItem = { key, state, text };
    if (who) item.who = who;
    if (act) item.act = act;
    items.push(item);
  };
  if (!r.read) {
    add("read", "wait", "its checks and files have not been read yet");
    return { verdict: "waiting", left: 0, merge: null, items };
  }
  const c: PrChecks = r.checks;
  const state = c.state;
  if ((state === "green" || state === "skipped") && c.incomplete) {
    add(
      "ci",
      "done",
      `GitHub's rollup says every check on the head commit passes (${c.contexts_read ?? c.total} of ` +
        `${c.contexts_total ?? "more"} read here)`,
    );
  } else if (state === "green" || state === "skipped") {
    add(
      "ci",
      "done",
      `${c.green ?? 0} check(s) pass on the head commit` +
        (c.false_red ? " (GitHub still shows it red for a cancelled run a later run superseded)" : ""),
    );
  } else if (state === "pending") add("ci", "wait", `still running: ${names(c.pending)}`);
  else if (state === "failing") add("ci", "todo", `failing: ${names(c.failing)}`, "agent", "agent");
  else if (state === "cancelled")
    add("ci", "todo", `cancelled and not re-run: ${names(c.cancelled)}`, "agent", "rerun");
  else if (state === "action_required") {
    add("ci", "todo", `a run waits for approval: ${names(c.action_required)}`, "maintainer");
  } else add("ci", "todo", "no check ran on the head commit", "maintainer");
  if (r.mergeable === "CONFLICTING") add("base", "todo", "conflicts with its base branch", "author", "update-branch");
  else if (r.mergeable === "MERGEABLE") {
    add(
      "base",
      "done",
      `merges into its base without a conflict${r.merge_state === "BEHIND" ? ", and is behind it" : ""}`,
    );
  } else add("base", "wait", "GitHub has not yet said whether it merges");
  if (r.draft) add("state", "todo", "still a draft: mark it ready when the work is complete", "author", "ready");
  else add("state", "done", "marked ready for review");
  const gate = r.gate;
  const label = r.label;
  const gateLabel = policy.gate.labels[0];
  if (gate.gated) {
    add("gate", "held", `held for the maintainer: ${pyStr(gate.reason)}`, "maintainer");
    if (label.state === "missing") {
      add(
        "label",
        "todo",
        `gated, but it carries no ${gateLabel} label` +
          (label.repo_has_label === false ? "; the repo has no such label yet" : ""),
        "agent",
        "gate-label",
      );
    } else if (label.state === "labelled") add("label", "done", `labelled ${gateLabel}`);
  } else add("gate", "done", "nothing holds it for a maintainer's review");
  let byMaintainer = Boolean(gate.gated);
  const holds = new Set(policy.readiness.hold_labels);
  const heldBy = [...new Set(r.labels ?? [])].filter((x) => holds.has(x)).sort();
  if (heldBy.length) {
    add("hold", "held", `carries the ${heldBy.join(", ")} label: a person decides`, "maintainer");
    byMaintainer = true;
  }
  const loop = reviewedLoop(r, policy);
  if (loop && !gate.gated) {
    add("loop", "held", loop, "maintainer");
    byMaintainer = true;
  }
  // The auto-merge lane uses only the policy's merge methods: a repository that allows none of them keeps the merge
  // with a person. Unread merge settings hold nothing here (the live verdict holds them).
  const methods = policy.auto_merge.methods;
  const allowed = r.allowed_methods ?? (r.merge_method ? [r.merge_method] : []);
  if (!gate.gated && methods.length && allowed.length && !allowed.some((m) => methods.includes(m))) {
    add(
      "method",
      "held",
      `the repo allows only ${allowed.map((m) => METHOD_WORDS[m] ?? m).join(" or ")} merges, and the policy lets ` +
        `the auto-merge lane use only ${methods.map((m) => METHOD_WORDS[m] ?? m).join(" or ")} merges`,
      "maintainer",
    );
    byMaintainer = true;
  }
  const tasks = r.tasks;
  if (tasks && Object.keys(tasks).length) {
    // An unticked "CI is green" is a claim the checks prove or refute: when every check on the head commit passes
    // it is not work left. Only `green` proves it: checks that were all skipped proved nothing.
    const open = Number(tasks.open || 0);
    const proven = state === "green" ? Math.min(ciClaims(tasks), open) : 0;
    const left = open - proven;
    if (left > 0) {
      const work = (tasks.items ?? []).map((t) => pyStr(t)).filter((t) => !(proven && isCiClaim(t)));
      const listed = work.length ? cut(work.join("; "), 240) : "the open ones are past the first five the queue keeps";
      add("tasks", "todo", `${left} unticked task(s) in the description: ${listed}`, "author");
    } else {
      const aside = [
        ...(tasks.options ? [`${tasks.options} unticked template option(s)`] : []),
        ...(proven ? [`${proven} unticked CI claim(s) the passing checks prove`] : []),
      ];
      add(
        "tasks",
        "done",
        `every task in the description is ticked (${pyStr(tasks.done)} of ${pyStr(tasks.total)}` +
          (aside.length ? `, ${aside.join(" and ")} aside)` : ")"),
      );
    }
  }
  const threads = Number(r.review_threads || 0);
  if (threads) add("threads", "todo", `${threads} unresolved review thread(s)`, "author");
  if (r.review === "CHANGES_REQUESTED") add("review", "todo", "a reviewer requested changes", "author");
  else if (r.review === "REVIEW_REQUIRED") add("review", "wait", "a required review is pending", "maintainer");
  else if (r.review === "APPROVED") add("review", "done", "approved");
  else add("review", "note", "no review is recorded on it");
  for (const d of r.decisions ?? []) {
    if (d.open) {
      add(
        "decision",
        "todo",
        `a question waits for the maintainer's answer: ${pyStr(d.question)}${d.problem ? ` (${d.problem})` : ""}`,
        "maintainer",
        "decide",
      );
    } else add("decision", "done", `answered ${pyStr(rec(d.decided).choice)}: ${pyStr(d.question)}`);
  }
  const todo = items.filter((i) => i.state === "todo");
  const waiting = items.filter((i) => i.state === "wait");
  const verdict = todo.length ? "not-ready" : waiting.length ? "waiting" : "ready";
  return { verdict, left: todo.length, merge: byMaintainer ? "maintainer" : "auto-merge", items };
}

/** What the one who moves a readiness item does, by the item's key, when it is the first thing left. */
export const SETTLE_ACTIONS: Readonly<Record<string, string>> = {
  threads: "answer the open review threads (fix or reply, then resolve)",
  tasks: "tick or remove the unticked tasks in the description",
  review: "address the requested changes",
};

/**
 * Who moves it next once readiness has spoken. `nextOf` reads the checks, the base and the gate; readiness also
 * reads the review threads, the task list, the hold labels, the automation a pull request came from and the merge
 * methods. The auto-merge lane is offered only when readiness agrees that nothing is left and the merge is the
 * lane's; otherwise the first item left says who moves it.
 */
export function settleNext(r: { key?: string; next?: PrNext | null; readiness?: Partial<PrReadiness> | null }): PrNext {
  const nxt = (r.next ?? {}) as PrNext;
  if (nxt.act !== "auto-merge") return nxt;
  const rd = r.readiness ?? {};
  if (rd.verdict === "ready" && rd.merge === "auto-merge") return nxt;
  const items = rd.items ?? [];
  const todo = items.find((i) => i.state === "todo");
  if (todo) {
    const out: PrNext = {
      who: todo.who || "author",
      action: Object.hasOwn(SETTLE_ACTIONS, todo.key) ? (SETTLE_ACTIONS[todo.key] as string) : "finish what is left",
      why: str(todo.text) || "readiness has an item left",
    };
    return todo.act ? { ...out, act: todo.act } : out;
  }
  const held = items.find((i) => i.state === "held");
  if (held || rd.merge === "maintainer") {
    return {
      who: "maintainer",
      action: "review and merge it",
      act: "merge",
      why: str(held?.text) || "the merge is the maintainer's",
    };
  }
  const wait = items.find((i) => i.state === "wait");
  if (wait) return { who: "ci", action: "wait", why: pyStr(wait.text) };
  // No verdict to agree with (a row built without its readiness): nothing goes to the lane unchecked.
  return { who: "ci", action: "read its merge readiness", why: "the row carries no readiness verdict" };
}
