/**
 * The PR queue's bulk actions: what each one would write, whether it can be undone, and which rows it has something
 * to do on by the last read. Merge and close are not among them (PRD FR21: not built in 1.0); they survive only as
 * `next.act` hints that the step is the maintainer's, on GitHub.
 *
 * In P0 no bulk action is built yet: each one is listed with `enabled: false` and the plan action that will carry it
 * (`op`, PRD § 6), so the queue can count where each would apply. Standing approval stays off (constitution I3).
 * The text here goes out in the API document and on the page, so it names no roadmap phase, requirement id or
 * hub term (the phases are in the comments only: the agent hand-off is P1, the bulk plans P2, FR21).
 *
 * Ported from hub tools/fleetcore/prqueue.py `ACTIONS` :866, `REVERSIBLE` :899, `standing_ok` :902,
 * `standing_view` :919, `action_enabled` :925, `actions_view` :937 and `applies` :947.
 */
import type { Policy } from "../policy";
import { PR_ACTIONS, type PrAction, type PrActionId, type PrStanding } from "../schemas";
import { openDecisions } from "./groups";

interface ActionMeta {
  title: string;
  writes: string;
  governed: string;
  /** The plan action that carries it once built (PRD § 6). */
  op?: string;
  reversible?: boolean;
  spend?: boolean;
  /** The answer is the maintainer's own: never applied by an agent. */
  maintainer?: boolean;
}

/** Every bulk action of the queue, in the order the queue lists them. */
export const PR_ACTION_META: Readonly<Record<PrActionId, ActionMeta>> = {
  ready: {
    title: "Mark ready for review",
    op: "pr.ready",
    writes: "the draft state",
    reversible: true,
    governed: "a plan you confirm, like every write",
  },
  "update-branch": {
    title: "Update branch from base",
    op: "pr.update_branch",
    writes: "a merge commit of the base onto the head branch",
    reversible: true,
    governed: "a base merge with a merge commit, never a rebase or a force-push",
  },
  rerun: {
    title: "Re-run cancelled or failed checks",
    op: "pr.rerun_checks",
    writes: "workflow re-runs, one at a time per pull request",
    reversible: true,
    governed: "a plan you confirm, like the run controls",
  },
  comment: {
    title: "Post or update the next-action comment",
    op: "pr.comment",
    writes: "one comment per pull request, edited in place by its marker",
    reversible: true,
    governed: "one comment, found again by its marker",
  },
  "gate-label": {
    title: "Add the gate label",
    op: "label.add",
    writes: "the policy's first gate label",
    reversible: true,
    governed: "the workspace policy's gate",
  },
  ask: {
    title: "Ask the maintainer a question",
    op: "question.ask",
    writes: "one comment per question, with its options, found again by its marker",
    reversible: true,
    governed: "one comment per question, found again by its marker",
  },
  decide: {
    title: "Answer a question",
    op: "question.answer",
    maintainer: true,
    writes: "the question's comment, edited in place with the answer",
    governed: "the answer is the maintainer's own, so it is never applied by an agent",
  },
  agent: {
    title: "Hand off to your own coding agent",
    spend: true,
    writes: "nothing from githubai: your agent opens a terminal session and proposes its change as a pull request",
    governed: "githubai calls no model, and your agent only proposes a change",
  },
};

/** The actions an agent could be allowed to apply without a confirm per plan: each can be undone, and none merges,
 * closes, spends or answers for the maintainer. */
export const REVERSIBLE: readonly PrActionId[] = PR_ACTIONS.filter((a) => PR_ACTION_META[a].reversible);

/** Whether an agent may apply `action` without a person's confirm on the plan: never while I3 stands. */
export function standingOk(action: string, policy: Policy): [boolean, string] {
  const meta = (PR_ACTION_META as Readonly<Record<string, ActionMeta>>)[action];
  if (!meta || !Object.hasOwn(PR_ACTION_META, action)) return [false, `unknown action ${JSON.stringify(action)}`];
  if (!meta.reversible) {
    return [
      false,
      `${action} is never applied without a person's confirm: ` +
        (meta.maintainer ? "the answer is the maintainer's own" : "it waits for a person's confirm"),
    ];
  }
  if (!policy.standing.enabled) {
    return [false, "off: an agent never applies a plan; every apply waits for a person's confirm"];
  }
  if (!policy.standing.actions.includes(action as PrActionId)) {
    return [false, `${action} is not in the policy's standing.actions`];
  }
  return [true, "a reversible action an agent may apply without a confirm per plan"];
}

export function standingView(policy: Policy): PrStanding {
  const st = policy.standing;
  return {
    enabled: st.enabled,
    actions: [...st.actions],
    per_hour: st.per_hour,
    why: st.enabled ? "on" : standingOk(st.actions[0] ?? "ready", policy)[1],
  };
}

/**
 * Whether a bulk action can be planned here. None is built in P0: each arrives with its plan action (PRD § 6; the
 * agent hand-off in P1, the bulk plans in P2, FR21). The reason a person reads names no phase.
 */
export function actionEnabled(action: string): [boolean, string] {
  if (!Object.hasOwn(PR_ACTION_META, action)) return [false, `unknown action ${JSON.stringify(action)}`];
  if (action === "agent") return [false, "not available yet: the hand-off to your own agent comes in a later release"];
  return [false, "not available yet: bulk pull-request plans come in a later release"];
}

export function actionsView(policy: Policy): PrAction[] {
  return PR_ACTIONS.map((id) => {
    const meta = PR_ACTION_META[id];
    const [enabled, why] = actionEnabled(id);
    const out: PrAction = {
      id,
      title: meta.title,
      writes: meta.writes,
      governed: meta.governed,
      enabled,
      why,
      spend: Boolean(meta.spend),
      reversible: Boolean(meta.reversible),
      standing: standingOk(id, policy)[0],
    };
    if (meta.op) out.op = meta.op;
    return out;
  });
}

/** The fields of a row `applies` reads. */
export interface AppliesRow {
  draft: boolean;
  private: boolean;
  labels: readonly string[];
  mergeable?: string | undefined;
  merge_state?: string | undefined;
  review?: string | undefined;
  checks: { state: string; cancelled: readonly string[]; failing: readonly string[] };
  decisions?: Parameters<typeof openDecisions>[0]["decisions"];
}

/**
 * Whether a bulk action has anything to do on a row, from the queue's last read. The plan asks GitHub again before
 * anything is written; this is what the page counts beside each action.
 */
export function applies(action: string, r: AppliesRow, policy: Policy): [boolean, string] {
  const checks = r.checks;
  switch (action) {
    case "ready":
      return r.draft ? [true, "a draft"] : [false, "not a draft"];
    case "update-branch":
      if (r.mergeable === "CONFLICTING") return [false, "conflicts with its base: a base merge cannot resolve it"];
      if (r.merge_state === "BEHIND") return [true, "behind its base"];
      // GitHub says BEHIND only where protection requires an up-to-date branch. A failing pull request may only lack
      // its base's fix, so it is a candidate; the plan reads how far behind it is.
      if (checks.state === "failing") {
        return [true, "failing checks: a base merge brings the base's fixes (the plan reads how far behind it is)"];
      }
      return [false, `merge state ${r.merge_state || "unknown"}: not behind as far as the last read says`];
    case "rerun":
      if (checks.cancelled.length || checks.failing.length) {
        return [true, `${checks.cancelled.length} cancelled, ${checks.failing.length} failing`];
      }
      return [false, "no cancelled or failing check"];
    case "comment":
      return [true, "posts or edits the next-action comment"];
    case "gate-label": {
      const label = policy.gate.labels[0];
      if (label === undefined) return [false, "the policy names no gate label"];
      const have = new Set(r.labels.map((x) => String(x).toLowerCase()));
      return have.has(label.toLowerCase()) ? [false, `already labelled ${label}`] : [true, "adds the gate label"];
    }
    case "agent":
      if (r.private) return [false, "a private repo: the hand-off never sends one to an agent"];
      if (checks.state === "failing" || r.review === "CHANGES_REQUESTED") {
        return [true, checks.state === "failing" ? "failing checks" : "changes requested"];
      }
      return [false, "no failing check and no change requested"];
    case "ask":
      return [true, "posts the question as one comment"];
    case "decide":
      return openDecisions(r).length ? [true, "an open question"] : [false, "no open question on it"];
    default:
      return [false, `unknown action ${JSON.stringify(action)}`];
  }
}
