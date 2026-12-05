/**
 * The PR queue read as decisions: the rows grouped by the decision each group takes (the open questions, what is
 * ready for the maintainer, the green drafts, what the repository's auto-merge lane may take, failing checks by cause,
 * conflicts), and
 * the hygiene work that cuts across them. A person or an agent works a group, not a hundred rows.
 *
 * Ported from hub tools/fleetcore/prdecide.py `open_decisions` :180, `GROUPS` :185, `group_of` :212, `cause_of`
 * :236, `groups` :259 and `hygiene` :291. The question comments themselves (`ask_body`, `parse`, `answer_body`)
 * arrive with the question plans in P2.
 */
import type { Policy } from "../policy";
import type { PrActionId, PrDecision, PrGroup, PrGroupId, PrGroupPart, PrHygiene, PrNextAct, PrWho } from "../schemas";

/** The fields of a row the grouping reads. */
export interface GroupRow {
  key: string;
  repo: string;
  next: { who: PrWho; act?: PrNextAct | undefined };
  mergeable?: string | undefined;
  draft?: boolean | undefined;
  kinds: readonly string[];
  checks: { failing: readonly string[] };
  decisions?: readonly PrDecision[] | undefined;
  flags: readonly string[];
  label: { state: string; repo_has_label?: boolean | undefined };
}

/** The questions on a row that still wait for an answer. */
export function openDecisions(r: { decisions?: readonly PrDecision[] | null | undefined }): PrDecision[] {
  return (r.decisions ?? []).filter((d) => d.open);
}

interface GroupDef {
  id: PrGroupId;
  title: string;
  who: PrWho;
  act: PrNextAct | null;
  hint: string;
}

/** The groups, in the order a row is matched against them (first match wins). */
export const PR_GROUP_DEFS: readonly GroupDef[] = [
  {
    id: "questions",
    title: "Questions for you",
    who: "maintainer",
    act: "decide",
    hint: "Someone asked you to choose. An answer given here is recorded on the pull request.",
  },
  {
    id: "decide",
    title: "Ready for your decision",
    who: "maintainer",
    act: null,
    hint: "Green, conflict-free and ready. Merging stays with you, on GitHub.",
  },
  {
    id: "mark-ready",
    title: "Green drafts to mark ready",
    who: "agent",
    act: "ready",
    hint: "Drafts whose checks pass and whose description leaves nothing open. Marking one ready starts its review.",
  },
  {
    id: "auto-merge",
    title: "Eligible for the auto-merge lane",
    who: "maintainer",
    act: null,
    hint:
      "Green, and no gate or rule of the policy holds them. The repository's own auto-merge lane may take each " +
      "(its label, or a trusted bot's pull request): it reviews the change, and GitHub merges it once the required " +
      "checks pass. Nothing here merges.",
  },
  {
    id: "fix-checks",
    title: "Failing checks",
    who: "agent",
    act: "agent",
    hint: "A check fails on the head commit. One cause often covers several pull requests: fix the cause once.",
  },
  {
    id: "rerun",
    title: "Cancelled checks to re-run",
    who: "agent",
    act: "rerun",
    hint: "A run was cancelled and no later run replaced it.",
  },
  {
    id: "update",
    title: "Behind their base",
    who: "agent",
    act: "update-branch",
    hint: "The repo wants the branch up to date with its base.",
  },
  {
    id: "conflicts",
    title: "Conflicts",
    who: "author",
    act: null,
    hint: "The branch conflicts with its base: its author, or an automation the repository runs, resolves it.",
  },
  {
    id: "waiting",
    title: "Waiting on a machine",
    who: "ci",
    act: null,
    hint: "Checks are running or GitHub is still computing. Nothing to do yet.",
  },
  {
    id: "author",
    title: "With their author",
    who: "author",
    act: null,
    hint: "A draft that says it is not finished, changes a reviewer requested, or other work the author still owes.",
  },
  {
    id: "other",
    title: "Needs a look",
    who: "maintainer",
    act: null,
    hint: "Something only you can unblock: a held run, a branch protection, a pull request CI never ran on.",
  },
];

/** The parts of `decide`, by the kind of decision. First match wins. */
export const DECIDE_PARTS: readonly (readonly [kind: string, title: string])[] = [
  ["release", "Releases"],
  ["ratification", "Ratifications"],
  ["security", "Security"],
  ["harness", "AI harness"],
  ["dependabot", "Dependabot"],
];
const EARLIER = " (an earlier run)";

/** The one group a row belongs to. */
export function groupOf(r: Pick<GroupRow, "next" | "mergeable" | "draft" | "decisions">): PrGroupId {
  const { who, act } = r.next;
  if (openDecisions(r).length) return "questions";
  if (who === "maintainer" && act === "merge") return "decide";
  if (act === "ready") return "mark-ready";
  if (act === "auto-merge") return "auto-merge";
  if (act === "agent") return "fix-checks";
  if (act === "rerun") return "rerun";
  if (act === "update-branch") return "update";
  // A conflict is its author's (a draft in conflict is still an unfinished draft); a machine wait is CI's.
  if (who === "author") return r.mergeable === "CONFLICTING" && !r.draft ? "conflicts" : "author";
  if (who === "ci") return r.mergeable === "CONFLICTING" ? "conflicts" : "waiting";
  return "other";
}

function repoName(repo: string): string {
  return repo.split("/").pop() ?? "";
}

/**
 * A failing pull request's cause, as (id, title): its repository and the checks that fail. Pull requests of one
 * repository failing the same checks share a cause, and usually one fix.
 */
export function causeOf(r: Pick<GroupRow, "repo" | "checks">): [id: string, title: string] {
  const names = [...new Set(r.checks.failing.map((n) => (n.endsWith(EARLIER) ? n.slice(0, -EARLIER.length) : n)))];
  names.sort();
  const listed = names.length
    ? names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "")
    : "a failing check";
  return [`${r.repo.toLowerCase()}|${names.map((n) => n.toLowerCase()).join("|")}`, `${repoName(r.repo)}: ${listed}`];
}

function partOf(group: PrGroupId, r: GroupRow): [string, string] | null {
  if (group === "decide") {
    const kinds = new Set(r.kinds);
    const hit = DECIDE_PARTS.find(([k]) => kinds.has(k));
    return hit ? [hit[0], hit[1]] : ["other", "Other gated changes"];
  }
  if (group === "fix-checks") return causeOf(r);
  return null;
}

/**
 * The rows as groups, empty ones left out, in `PR_GROUP_DEFS` order. Each carries its rows' keys, its parts (the
 * kinds of decision, the causes of failure, largest first for causes) and whether its bulk action is one an agent
 * may apply under standing approval (`standing`, empty while standing approval is off).
 */
export function groupsOf(rows: readonly GroupRow[], standing: readonly PrActionId[] = []): PrGroup[] {
  const active = new Set<string>(standing);
  const by = new Map<PrGroupId, GroupRow[]>(PR_GROUP_DEFS.map((g) => [g.id, []]));
  for (const r of rows) by.get(groupOf(r))?.push(r);
  const out: PrGroup[] = [];
  for (const g of PR_GROUP_DEFS) {
    const members = by.get(g.id) ?? [];
    if (!members.length) continue;
    const parts = new Map<string, PrGroupPart>();
    for (const r of members) {
      const part = partOf(g.id, r);
      if (!part) continue;
      const p = parts.get(part[0]) ?? { id: part[0], title: part[1], count: 0, keys: [] };
      p.keys.push(r.key);
      p.count += 1;
      parts.set(part[0], p);
    }
    const ordered = [...parts.values()];
    if (g.id === "fix-checks") {
      ordered.sort((a, b) => b.count - a.count || cmpStr(a.title.toLowerCase(), b.title.toLowerCase()));
    } else if (g.id === "decide") {
      const order = [...DECIDE_PARTS.map(([k]) => k), "other"];
      ordered.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    }
    out.push({
      id: g.id,
      title: g.title,
      who: g.who,
      act: g.act,
      hint: g.hint,
      count: members.length,
      keys: members.map((r) => r.key),
      parts: ordered,
      standing: Boolean(g.act && active.has(g.act)),
    });
  }
  return out;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * What a pull request says about itself that the queue reads differently, as work an agent can close: the missing
 * gate label and the out-of-date next-action comment. Cuts across the groups.
 */
export function hygieneOf(
  rows: readonly GroupRow[],
  policy: Policy,
  standing: readonly PrActionId[] = [],
): PrHygiene[] {
  const active = new Set<string>(standing);
  const label = policy.gate.labels[0] ?? "gate";
  const out: PrHygiene[] = [];
  const unlabelled = rows.filter((r) => r.flags.includes("unlabelled"));
  const can = unlabelled.filter((r) => r.label.repo_has_label !== false).map((r) => r.key);
  const without = [...new Set(unlabelled.filter((r) => r.label.repo_has_label === false).map((r) => r.repo))].sort();
  if (unlabelled.length) {
    const item: PrHygiene = {
      id: "label",
      title: `Gated, with no ${label} label`,
      act: "gate-label",
      count: can.length,
      keys: can,
      standing: active.has("gate-label"),
      hint: "A maintainer must review these for the paths they change, but the label does not say so.",
    };
    if (without.length) {
      item.blocked = {
        count: unlabelled.length - can.length,
        repos: without,
        why: `the repo has no ${label} label yet; creating one is a repo change the queue does not make`,
      };
    }
    out.push(item);
  }
  const stale = rows.filter((r) => r.flags.includes("stale-comment")).map((r) => r.key);
  if (stale.length) {
    out.push({
      id: "comment",
      title: "Next-action comment out of date",
      act: "comment",
      count: stale.length,
      keys: stale,
      standing: active.has("comment"),
      hint: "A fact contradicts the comment: commits after it, or an action it names that no longer applies.",
    });
  }
  return out;
}
