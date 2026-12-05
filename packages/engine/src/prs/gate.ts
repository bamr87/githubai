/**
 * The review gate: what holds a pull request for the maintainer, under the workspace's policy. `gateVerdict` is the
 * whole live verdict a machine can read (labels, repository rules, release heads, merge settings, trusted authors,
 * major Dependabot bumps, gated paths, review, mergeability and checks), applied to what GitHub says now and to
 * nothing remembered: anything it cannot read counts as a reason. `gateOf` asks it of the pull request as if it
 * were green and mergeable, so the answer is the gate alone; `autoMergeOf` asks it of the pull request as it is, with
 * the repository's merge settings, for the repository's own auto-merge lane.
 *
 * Ported from hub tools/weekly/closeout.py (`_base` :116, `trust` :123, `trusted_author` :138, `major_bump` :145,
 * `_held` :184, `gate_patterns` :471, `gate_verdict` :479) and tools/fleetcore/prqueue.py (`_gate_pr` :623,
 * `gate_of` :655, `agent_merge_of` :671), de-fleeted: every list is the policy's, and the hub's rules for its own
 * agent's merge (a public repository, a merge commit, the default branch) are the policy's `auto_merge` section, whose
 * defaults are the auto-merge lane's own. Nothing here merges: no agent merges (constitution § 4).
 */
import type { Policy } from "../policy";
import type { PrCheckRun } from "../schemas";
import { type GateRollupRow, rollupForGate, unreadContextsRow } from "./checks";
import { type Loose, list, pyStr, rec, str, truthy } from "./py";
import { checksGreen } from "./rollup";
import type { PrDetail, PrRecord } from "./types";

/** Whose pull requests the gate trusts, as bare lower-case logins. */
export interface Trust {
  people: ReadonlySet<string>;
  bots: ReadonlySet<string>;
  dependabot: ReadonlySet<string>;
}

/** Where a pull request the verdict holds belongs. `gone`: no longer open. */
export type GateWhere = "gone" | "wait" | "maintainer" | "carry" | "fix" | "resolve";
export type GateVerdict = readonly [where: GateWhere, why: string];

/**
 * What the live verdict reads about a repository before it calls a pull request eligible for the auto-merge lane
 * (null or absent: not read, which holds wherever the policy's `auto_merge` rules need it).
 */
export interface RepoMergeFacts {
  allow_merge_commit?: boolean | null;
  allow_squash_merge?: boolean | null;
  allow_rebase_merge?: boolean | null;
  default_branch?: string | null;
  private?: boolean | null;
}

type MergeMethodName = Policy["auto_merge"]["methods"][number];
const METHOD_FACT: Readonly<Record<MergeMethodName, keyof RepoMergeFacts>> = {
  merge: "allow_merge_commit",
  squash: "allow_squash_merge",
  rebase: "allow_rebase_merge",
};
const METHOD_NAME: Readonly<Record<MergeMethodName, string>> = {
  merge: "merge commit",
  squash: "squash",
  rebase: "rebase",
};

/** Why the repository's merge settings keep a pull request from the auto-merge lane, or null when they do not. */
function methodHold(facts: RepoMergeFacts, policy: Policy): string | null {
  const wanted: MergeMethodName[] = policy.auto_merge.methods.length
    ? [...policy.auto_merge.methods]
    : ["merge", "squash", "rebase"];
  const allowed = wanted.map((m) => facts[METHOD_FACT[m]]);
  if (allowed.some((a) => a === true)) return null;
  if (allowed.every((a) => a === false)) {
    return `this repo allows none of the merge methods the policy gives the auto-merge lane (${wanted
      .map((m) => METHOD_NAME[m])
      .join(", ")})`;
  }
  return "this repo's merge settings could not be read";
}

/** Whether the pull request carries the policy's auto-merge lane label (any case). */
export function laneLabelled(labels: readonly unknown[], policy: Policy): boolean {
  const label = policy.auto_merge.label.trim().toLowerCase();
  return label !== "" && labels.some((l) => pyStr(l).toLowerCase() === label);
}

/** A login without its bot spelling, and whether it was spelled as a bot (`app/x`, `x[bot]`). */
export function baseLogin(login: unknown): [name: string, marked: boolean] {
  const name = str(login).trim().toLowerCase();
  const marked = name.startsWith("app/") || name.endsWith("[bot]");
  let out = name.startsWith("app/") ? name.slice(4) : name;
  if (out.endsWith("[bot]")) out = out.slice(0, -5);
  return [out, marked];
}

const trustCache = new WeakMap<Policy, Trust>();

/**
 * Whose pull requests the gate trusts (and the auto-merge lane takes without its label): the policy's people, its
 * bots and its Dependabot logins. People and bots
 * are kept apart, because a person can register the login a bot is known by: a name listed as `x[bot]` or `app/x`
 * is trusted only as a bot, a bare name in `people` only as a person. Cached per policy object: a policy is never
 * changed in place (`policyOf` returns a new one).
 */
export function trustOf(policy: Policy): Trust {
  const cached = trustCache.get(policy);
  if (cached) return cached;
  const people = new Set<string>();
  const bots = new Set<string>();
  for (const raw of policy.trust.people) {
    const [name, marked] = baseLogin(raw);
    if (name) (marked ? bots : people).add(name);
  }
  for (const raw of policy.trust.bots) {
    const [name] = baseLogin(raw);
    if (name) bots.add(name);
  }
  const dependabot = new Set(policy.trust.dependabot.map((a) => baseLogin(a)[0]).filter(Boolean));
  for (const name of dependabot) bots.add(name);
  const out = { people, bots, dependabot };
  trustCache.set(policy, out);
  return out;
}

export function trustedAuthor(login: unknown, isBot: boolean, who: Trust): boolean {
  const [name, marked] = baseLogin(login);
  if (!name) return false;
  return isBot || marked ? who.bots.has(name) : who.people.has(name);
}

const BUMP_RX = /\bfrom\s+[~^<>=\s]*v?(\d[\w.+-]*)\s+to\s+[~^<>=\s]*v?(\d[\w.+-]*)/i;

function lead(version: string): number[] {
  const nums = [...(version.match(/\d+/g) ?? []).slice(0, 2).map(Number), 0, 0];
  return nums[0] ? [nums[0]] : [0, nums[1] ?? 0];
}

/**
 * Whether a Dependabot title states a breaking move (the major, or under 0.x the minor). Null when it states no
 * versions, as a grouped update does: then a major bump cannot be ruled out.
 */
export function majorBump(title: string): boolean | null {
  const m = BUMP_RX.exec(title || "");
  if (!m) return null;
  const to = lead(m[2] as string);
  const from = lead(m[1] as string);
  for (let i = 0; i < Math.min(to.length, from.length); i += 1) {
    if ((to[i] as number) !== (from[i] as number)) return (to[i] as number) > (from[i] as number);
  }
  return to.length > from.length;
}

/** The labels on an item that hold it: the policy's gate labels, then its hold labels, as the policy spells them. */
export function heldLabels(labels: readonly unknown[], policy: Policy): string[] {
  const have = new Set(labels.map((x) => pyStr(x).toLowerCase()));
  const wanted = [...new Set([...policy.gate.labels, ...policy.gate.hold_labels])];
  return wanted.filter((x) => have.has(x.toLowerCase()));
}

/**
 * The gated paths for a repository, compiled. A pattern that does not compile throws: a gate that cannot be read
 * holds everything (the caller turns the error into a hold).
 */
export function gatePatterns(policy: Policy, repo: string): [RegExp, string][] {
  const own = Object.entries(policy.gate.repo_paths).find(([k]) => k.toLowerCase() === repo.toLowerCase())?.[1] ?? [];
  return [
    ...policy.gate.paths.map((p) => [new RegExp(p, "i"), "a maintainer must review"] as [RegExp, string]),
    ...own.map((p) => [new RegExp(p, "i"), "this repo's own content gate holds"] as [RegExp, string]),
  ];
}

/**
 * Why a live pull request (in `gh pr view --json` shape) is not eligible for the repository's auto-merge lane, as
 * (where it belongs, why), or null when nothing holds it. `facts` is what the repository says now; when given, the
 * policy's `auto_merge` rules read them: the merge methods the lane may use, private repositories and the default
 * branch. A pull request needs a trusted author, or the policy's lane label (the lane's own rule). A required check
 * that has not started yet has no entry to read: no read removes that limit.
 */
export function gateVerdict(
  prInput: unknown,
  policy: Policy,
  who: Trust,
  repo = "",
  facts?: RepoMergeFacts | null,
): GateVerdict | null {
  const pr = rec(prInput);
  const state = pr.state;
  if (state === "MERGED" || state === "CLOSED") return ["gone", `it is ${state.toLowerCase()}`];
  if (state !== "OPEN") return ["wait", "its state could not be read"];
  const labels = pr.labels;
  const head = pr.headRefName;
  const labelsOk =
    Array.isArray(labels) && labels.every((l) => typeof l === "object" && l !== null && typeof l.name === "string");
  if (typeof pr.isDraft !== "boolean" || typeof head !== "string" || !head || !labelsOk) {
    return ["maintainer", "its labels, draft state or head branch could not be read"];
  }
  if (pr.isDraft) return ["carry", "it is a draft"];
  const held = heldLabels(
    (labels as Loose[]).map((l) => l.name),
    policy,
  );
  if (held.length) return ["maintainer", `labelled ${held.join(", ")}`];
  if (policy.gate.never_merge.some((r) => r.toLowerCase() === repo.toLowerCase())) {
    return ["maintainer", "this repo's own rules keep every merge with the maintainer"];
  }
  if (policy.gate.release_heads.some((prefix) => head.startsWith(prefix))) {
    return ["maintainer", "a release pull request: merging it tags and publishes the release"];
  }
  if (facts !== null && facts !== undefined) {
    const lane = policy.auto_merge;
    if (!lane.private_repos && facts.private !== false) {
      return [
        "maintainer",
        "a private repo, or one whose visibility could not be read: the policy keeps the auto-merge lane out of private repos",
      ];
    }
    const method = methodHold(facts, policy);
    if (method) return ["maintainer", method];
    if (lane.default_branch_only && (!facts.default_branch || pr.baseRefName !== facts.default_branch)) {
      return ["maintainer", `it targets ${str(pr.baseRefName) || "an unknown branch"}, not the repo's default branch`];
    }
  }
  const author = rec(pr.author);
  const login = str(author.login);
  const isBot = truthy(author.is_bot);
  // The lane's own rule: a trusted author, or its label (which only someone who may triage the repository can add).
  const labelled = laneLabelled(
    (labels as Loose[]).map((l) => l.name),
    policy,
  );
  if (!labelled && !trustedAuthor(login, isBot, who)) {
    return ["maintainer", `its author (${login || "unknown"}) is not on the trusted list`];
  }
  const [name, marked] = baseLogin(login);
  if ((isBot || marked) && who.dependabot.has(name)) {
    const bump = majorBump(str(pr.title));
    if (bump === null) {
      return ["maintainer", "a Dependabot update that states no versions, so a major bump cannot be ruled out"];
    }
    if (bump) return ["maintainer", "a major Dependabot bump"];
  }
  const files = pr.files;
  if (
    !Array.isArray(files) ||
    !files.length ||
    !files.every((f) => typeof f === "object" && f !== null && truthy((f as Loose).path))
  ) {
    return ["maintainer", "its changed files could not be read"];
  }
  const rows = files as Loose[];
  if (rows.length >= 100) return ["maintainer", "it changes 100 files or more, past what one read returns"];
  if (!rows.every((f) => typeof f.changeType === "string" && f.changeType)) {
    return ["maintainer", "how its files changed could not be read, so a rename cannot be ruled out"];
  }
  const moved = rows.filter((f) => ["RENAMED", "COPIED"].includes(String(f.changeType).toUpperCase()));
  if (moved.length) {
    return ["maintainer", `it renames or copies ${pyStr(moved[0]?.path)}, and the path it came from cannot be read`];
  }
  let patterns: [RegExp, string][];
  try {
    patterns = gatePatterns(policy, repo);
  } catch {
    return ["maintainer", "a gated path in the policy does not compile, so nothing can be called ready"];
  }
  for (const f of rows) {
    for (const [rx, whose] of patterns) {
      if (rx.test(pyStr(f.path))) return ["maintainer", `it changes ${pyStr(f.path)}, which ${whose}`];
    }
  }
  if (pr.reviewDecision === "CHANGES_REQUESTED") return ["fix", "changes were requested"];
  if (pr.mergeable === "CONFLICTING") return ["resolve", "conflicts with its base"];
  if (pr.mergeable !== "MERGEABLE" || !["CLEAN", "HAS_HOOKS"].includes(String(pr.mergeStateStatus))) {
    return ["wait", `merge state ${str(pr.mergeStateStatus) || "unknown"} (${str(pr.mergeable) || "unknown"})`];
  }
  const [ok, why] = checksGreen(pr.statusCheckRollup);
  if (ok) return null;
  return [why.startsWith("no check") ? "maintainer" : why.includes("concluded") ? "fix" : "wait", why];
}

/**
 * A pull request in the shape `gh pr view --json` gives `gateVerdict`. `live` false asks the gate alone: the pull
 * request as if it were green, mergeable and not a draft.
 */
export function gatePr(rec_: PrRecord, detail: PrDetail, live: boolean, collapsed: readonly PrCheckRun[]): Loose {
  const files = detail.files;
  const pr: Loose = {
    state: "OPEN",
    isDraft: live ? Boolean(rec_.draft) : false,
    headRefName: str(rec_.head),
    baseRefName: rec_.base ?? null,
    title: str(rec_.title),
    labels: list(rec_.labels).map((x) => ({ name: pyStr(x) })),
    author: { login: str(rec_.author), is_bot: Boolean(rec_.bot) },
    files: Array.isArray(files) ? files.map((f) => ({ path: f.path ?? null, changeType: f.change ?? null })) : null,
  };
  if (Array.isArray(files) && Number(detail.files_total || 0) > files.length) {
    pr.files = null; // a read that did not return every file cannot rule a gated path out
  }
  if (live) {
    const e = rec(rec_.enrich);
    pr.mergeable = detail.mergeable || e.mergeable || null;
    pr.mergeStateStatus = detail.merge_state || e.merge_state || null;
    pr.reviewDecision = detail.review || e.review || null;
    // The checks a read did not hold stand in as GitHub's rollup says they are: never a pass on a first page alone.
    const unread = unreadContextsRow(detail);
    pr.statusCheckRollup = [...rollupForGate(collapsed), ...(unread ? [unread] : [])] satisfies GateRollupRow[];
  } else {
    pr.mergeable = "MERGEABLE";
    pr.mergeStateStatus = "CLEAN";
    pr.reviewDecision = null;
    pr.statusCheckRollup = [{ name: "gate-only", status: "COMPLETED", conclusion: "SUCCESS" }];
  }
  return pr;
}

/** The review gate alone (`gateVerdict` on the hypothetical green pull request). */
export function gateOf(
  record: PrRecord,
  detail: PrDetail,
  policy: Policy,
  indexKinds: readonly string[] = [],
): { gated: boolean; reason: string } {
  if (!detail.read) {
    return { gated: true, reason: "its changed files have not been read yet, so the gate cannot be ruled out" };
  }
  const verdict = gateVerdict(gatePr(record, detail, false, []), policy, trustOf(policy), str(record.repo));
  if (verdict === null) {
    if (indexKinds.includes("ratification")) {
      return { gated: true, reason: "it changes a governing document: only the maintainer merges it" };
    }
    return { gated: false, reason: "no gate label, governing path, release head or repo rule holds it" };
  }
  const [where, why] = verdict;
  return { gated: where === "maintainer", reason: why };
}

/**
 * Whether the pull request is eligible for the repository's own auto-merge lane now, by the whole live verdict on
 * the collapsed checks and the policy's `auto_merge` rules. Eligible is not merged: the lane reviews it, and GitHub's
 * auto-merge waits for branch protection; githubai never merges, and no agent does.
 */
export function autoMergeOf(
  record: PrRecord,
  detail: PrDetail,
  policy: Policy,
  collapsed: readonly PrCheckRun[],
): { ok: boolean; why: string } {
  if (!detail.read) return { ok: false, why: "not read yet" };
  const repo = rec(detail.repo);
  const fact = <T>(key: string): T | null => (repo[key] as T | null | undefined) ?? null;
  const facts: RepoMergeFacts = {
    allow_merge_commit: fact<boolean>("merge_commit"),
    allow_squash_merge: fact<boolean>("squash"),
    allow_rebase_merge: fact<boolean>("rebase"),
    default_branch: fact<string>("default_branch"),
    private: fact<boolean>("private"),
  };
  const verdict = gateVerdict(
    gatePr(record, detail, true, collapsed),
    policy,
    trustOf(policy),
    str(record.repo),
    facts,
  );
  return verdict === null
    ? { ok: true, why: "every gate a machine can read has passed" }
    : { ok: false, why: verdict[1] };
}
