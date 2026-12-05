/**
 * The PR queue (FR18): every open pull request in a workspace as one row that says who moves it next, what they
 * do and why, with its checks (superseded runs set aside), its review gate under the workspace policy, its merge
 * readiness and the group of rows that take the same decision; then the fan-out batches and the counts.
 *
 * Pure: it reads no network and writes nothing. The core's reader reads GitHub (the open pull requests, then a
 * detail read per pull request for the head commit's checks, the changed files, the repository's merge settings and
 * the triage comment) and hands the records to `build()` here.
 *
 * Ported from hub tools/fleetcore/prqueue.py `_days` :586, `_base_login` :594, `kinds_of` :598, `next_of` :685,
 * `row` :759, `batch_heads_of` :805 and `build` :815, de-fleeted: the trusted authors, the release heads, the
 * harness paths and the gate label are the policy's, and the hub's commands and section references are gone.
 */
import type { Policy } from "../policy";
import {
  PR_CHECK_STATES,
  PR_FLAGS,
  PR_KINDS,
  PR_VERDICTS,
  PR_WHO,
  type PrBatch,
  type PrChecks,
  type PrCounts,
  type PrDecision,
  type PrKind,
  type PrNext,
  type PrNextAct,
  type PrQueueBuild,
  type PrRow,
  type PrTasks,
  type PrWho,
  SCHEMA_IDS,
} from "../schemas";
import { actionsView, applies, standingView } from "./actions";
import { checksSummary, collapseChecks } from "./checks";
import { autoMergeOf, gateOf, laneLabelled, trustOf } from "./gate";
import { groupOf, groupsOf, hygieneOf, openDecisions } from "./groups";
import { cmpTuple, compileI, daysSince, dropNone, list, or, pyStr, rec, str, truthy } from "./py";
import { allowedMethods, mergeMethod, readinessOf, settleNext } from "./readiness";
import { commentOf, flagsOf, labelOf, parseTriage } from "./triage";
import type { PrDetail, PrIndexKinds, PrRecord } from "./types";

/** A draft that says it is not finished: nobody marks one of these ready for its author. */
const UNFINISHED_TITLE = /\bwip\b|\bdraft\b|\bdo not merge\b|\bdnm\b|\bnot ready\b/i;
const SECURITY_TEXT = /\bsecurity\b|\bCVE-\d{4}-\d+|\bGHSA-[\w-]+|\bvulnerab/i;
const RELEASE_TITLE = /^chore(\([^)]*\))?: release\b|^release[: ]/i;
/** Heads a batch is never made of: they repeat by convention, not because one change was fanned out. */
const NOT_BATCH = /^(dependabot\/|release-please--|renovate\/|main$|master$|dev$|develop$|gh-pages$)/i;
/** Authors whose pull requests GitHub's own token opened, which fires no workflow. */
const BOT_CI_AUTHORS = new Set(["github-actions", "app/github-actions"]);

function baseLogin(login: unknown): string {
  let name = str(login).toLowerCase();
  if (name.startsWith("app/")) name = name.slice(4);
  if (name.endsWith("[bot]")) name = name.slice(0, -5);
  return name;
}

/** The kinds of a pull request: security, dependabot, release, batch, harness, ratification, draft. */
export function kindsOf(
  record: PrRecord,
  detail: PrDetail | null | undefined,
  policy: Policy,
  batchHeads: ReadonlySet<string>,
  indexKinds: readonly string[] = [],
): PrKind[] {
  const d = detail ?? {};
  const labels = list(record.labels).map((x) => pyStr(x).toLowerCase());
  const head = str(record.head);
  const title = str(record.title);
  const paths = list(d.files).map((f) => str(rec(f).path));
  const out: PrKind[] = [];
  if (
    labels.some((lb) => lb.includes("security")) ||
    SECURITY_TEXT.test(title) ||
    SECURITY_TEXT.test(head) ||
    paths.some((p) => /(^|\/)SECURITY\.md$/i.test(p))
  ) {
    out.push("security");
  }
  if (trustOf(policy).dependabot.has(baseLogin(record.author))) out.push("dependabot");
  if (policy.gate.release_heads.some((p) => head.startsWith(p)) || RELEASE_TITLE.test(title)) out.push("release");
  if (batchHeads.has(head)) out.push("batch");
  const harness = policy.prs.harness_paths.map(compileI).filter((rx): rx is RegExp => rx !== null);
  const heads = policy.prs.harness_heads.map(compileI).filter((rx): rx is RegExp => rx !== null);
  if (
    paths.some((p) => harness.some((rx) => rx.test(p))) ||
    heads.some((rx) => rx.test(head)) ||
    labels.includes("harness")
  ) {
    out.push("harness");
  }
  if (indexKinds.includes("ratification")) out.push("ratification");
  if (record.draft) out.push("draft");
  return out;
}

function nxt(who: PrWho, action: string, why: string, act?: PrNextAct, command?: string): PrNext {
  const out: PrNext = { who, action, why };
  if (act) out.act = act;
  if (command) out.command = command;
  return out;
}

/**
 * The next step for a pull request the repository's auto-merge lane may take: it is the maintainer's, because a
 * person hands a pull request to the lane with its label (constitution I7: lanes are reached by labels), and nothing
 * here merges (§ 4). The `auto-merge` act is a hint, like `merge`: no bulk action applies the label yet.
 */
export function laneNext(record: PrRecord, autoMerge: { why: string }, policy: Policy): PrNext {
  const label = policy.auto_merge.label.trim();
  const lane = "the repository's auto-merge lane reviews it, and GitHub merges it once the required checks pass";
  if (label && laneLabelled(list(record.labels), policy)) {
    return nxt(
      "maintainer",
      "let the auto-merge lane finish, or merge it on GitHub",
      `${autoMerge.why}; it carries the ${label} label, so ${lane}`,
      "auto-merge",
    );
  }
  if (label) {
    return nxt(
      "maintainer",
      `add the ${label} label to hand it to the auto-merge lane`,
      `${autoMerge.why}: ${lane}`,
      "auto-merge",
    );
  }
  return nxt("maintainer", "merge it, or let the repository's auto-merge lane take it", autoMerge.why, "auto-merge");
}

/** Who moves the pull request next, what they do and why, and the bulk action (or hint) that does it (`act`). */
export function nextOf(
  record: PrRecord,
  detail: PrDetail,
  checks: PrChecks,
  gate: { gated: boolean; reason: string },
  autoMerge: { ok: boolean; why: string },
  policy: Policy,
  now: Date,
  decisions: readonly PrDecision[] = [],
): PrNext {
  if (!detail.read)
    return nxt("ci", "read its checks and files", "the queue has not read this pull request's detail yet");
  const waiting = openDecisions({ decisions });
  const first = waiting[0];
  if (first) {
    // A question asked of the maintainer comes before anything else: someone is stopped on it.
    const more = waiting.length > 1 ? ` (and ${waiting.length - 1} more)` : "";
    return nxt(
      "maintainer",
      `answer: ${str(first.question) || "a question"}${more}`,
      `asked by ${str(first.asked_by) || "an agent"}; the pull request waits on the answer`,
      "decide",
    );
  }
  const e = rec(record.enrich);
  const mergeable = or<unknown>(detail.mergeable, e.mergeable);
  const state = or<unknown>(detail.merge_state, e.merge_state);
  const review = or<unknown>(detail.review, e.review);
  const idle = daysSince(record.updated_at, now) || 0;
  const login = baseLogin(record.author);
  const failing = () => `failing: ${checks.failing.slice(0, 3).join(", ")}`;
  if (record.draft) {
    if (idle >= policy.prs.draft_stale_days) {
      return nxt("maintainer", "close it, or say who finishes it", `a draft untouched for ${idle} days`, "close");
    }
    if (checks.state === "failing") return nxt("agent", "fix the failing checks", failing(), "agent");
    if ((checks.state === "green" || checks.state === "skipped") && mergeable !== "CONFLICTING") {
      // Marking a finished draft ready is clerical, so it is an agent's; a draft that says it is not finished stays
      // with its author, and nobody marks it ready for them.
      const tasks = rec(detail.tasks);
      const unfinished = UNFINISHED_TITLE.test(str(record.title))
        ? "its title says so"
        : truthy(tasks.open)
          ? `${pyStr(tasks.open)} task(s) in its description are unticked`
          : "";
      if (unfinished) {
        return nxt(
          "author",
          "finish the draft, then mark it ready",
          `a green draft that is not finished: ${unfinished}`,
        );
      }
      return nxt(
        "agent",
        "mark it ready for review",
        "a draft whose checks pass and whose description leaves nothing open",
        "ready",
        `gh pr ready ${pyStr(record.number)} --repo ${pyStr(record.repo)}`,
      );
    }
    return nxt("author", "finish the draft", "a draft in progress");
  }
  // A conflict is its author's to resolve: an ordinary repository runs nothing that resolves one.
  if (mergeable === "CONFLICTING") return nxt("author", "resolve the conflict", "conflicts with its base");
  if (checks.state === "failing") return nxt("agent", "fix the failing checks", failing(), "agent");
  if (checks.state === "action_required") {
    return nxt(
      "maintainer",
      "approve the held workflow run",
      `a run waits for approval: ${checks.action_required.slice(0, 3).join(", ")}`,
    );
  }
  if (checks.state === "cancelled") {
    return nxt(
      "agent",
      "re-run the cancelled checks",
      `cancelled with no later run: ${checks.cancelled.slice(0, 3).join(", ")}`,
      "rerun",
    );
  }
  if (checks.state === "none" && BOT_CI_AUTHORS.has(login)) {
    return nxt(
      "maintainer",
      "make CI run: push to it with a token that triggers workflows, or close and reopen it",
      "opened with GITHUB_TOKEN, which fires no workflow, so nothing ever checked it",
    );
  }
  if (state === "BEHIND") {
    return nxt(
      "agent",
      "update the branch from its base",
      "behind its base, and the repo requires it up to date",
      "update-branch",
    );
  }
  // Requested changes are the author's, whatever the checks say: it is not a failing check (no `agent` act).
  if (review === "CHANGES_REQUESTED") return nxt("author", "address the review comments", "changes were requested");
  if (checks.state === "pending") {
    return nxt("ci", "wait for the checks", `running: ${checks.pending.slice(0, 3).join(", ")}`);
  }
  if (gate.gated) {
    const method = mergeMethod(detail.repo) ?? "merge";
    return nxt(
      "maintainer",
      "review and merge it",
      gate.reason,
      "merge",
      `gh pr merge ${pyStr(record.number)} --repo ${pyStr(record.repo)} --${method}`,
    );
  }
  if (state === "BLOCKED") {
    return nxt(
      "maintainer",
      "review it: branch protection blocks the merge",
      "merge state BLOCKED (a required review?)",
    );
  }
  if (!["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(String(state))) {
    return nxt("ci", "wait for GitHub to compute mergeability", `merge state ${str(state) || "unknown"}`);
  }
  if (checks.state === "none" || checks.state === "skipped") {
    return nxt("maintainer", "decide: nothing proves it green", "no check succeeded on it", "merge");
  }
  if (autoMerge.ok) return laneNext(record, autoMerge, policy);
  return nxt("maintainer", "merge it", autoMerge.why, "merge");
}

const UNREAD_STATE: Readonly<Record<string, PrChecks["state"]>> = {
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
  SUCCESS: "green",
};

/** One open pull request as the queue reads it. */
export function row(
  record: PrRecord,
  detail: PrDetail | null | undefined,
  policy: Policy,
  now: Date,
  batchHeads: ReadonlySet<string>,
  indexKinds: readonly string[] = [],
): PrRow {
  const d: PrDetail = detail ?? {};
  const read = Boolean(d.read);
  const collapsed = read ? collapseChecks(d.contexts) : [];
  const e = rec(record.enrich);
  const checks = checksSummary(collapsed, (or<unknown>(d.rollup, e.checks) ?? null) as string | null, {
    complete: read ? d.contexts_complete : null,
    read: Array.isArray(d.contexts) ? d.contexts.length : null,
    total: d.contexts_total,
  });
  if (!read) {
    const s = str(e.checks);
    checks.state = Object.hasOwn(UNREAD_STATE, s) ? (UNREAD_STATE[s] as PrChecks["state"]) : "none";
    checks.unread = true;
  }
  const gate = gateOf(record, d, policy, indexKinds);
  const autoMerge = autoMergeOf(record, d, policy, collapsed);
  const decisions = list(d.decisions).filter((x): x is PrDecision => truthy(rec(x).id));
  const comment_ = rec(d.triage);
  const triage = parseTriage(comment_.body as string | null | undefined, policy);
  if (triage) {
    if (truthy(comment_.url)) triage.url = String(comment_.url);
    if (truthy(comment_.updated_at)) triage.updated_at = String(comment_.updated_at);
  }
  const labels = list(record.labels).map((x) => x as string);
  labels.sort();
  const head = record.head ?? null;
  const base: Record<string, unknown> = {
    key: `${pyStr(record.repo)}#${pyStr(record.number)}`,
    repo: record.repo,
    number: record.number,
    title: record.title,
    url: record.url,
    author: record.author,
    bot: Boolean(record.bot),
    draft: Boolean(record.draft),
    private: Boolean(record.private),
    labels,
    created_at: record.created_at,
    updated_at: record.updated_at,
    age_days: daysSince(record.created_at, now),
    idle_days: daysSince(record.updated_at, now),
    head,
    base: record.base,
    head_sha: d.head_sha,
    mergeable: or<unknown>(d.mergeable, e.mergeable),
    merge_state: or<unknown>(d.merge_state, e.merge_state),
    review: or<unknown>(d.review, e.review),
    files: or<unknown>(d.files_total, e.files),
    checks,
    check_runs: collapsed,
    kinds: kindsOf(record, d, policy, batchHeads, indexKinds),
    batch: head !== null && batchHeads.has(head) ? head : null,
    gate,
    merge_method: mergeMethod(d.repo),
    auto_merge: autoMerge,
    next: nextOf(record, d, checks, gate, autoMerge, policy, now, decisions),
    triage,
    read,
    read_at: d.read_at,
    review_threads: d.unresolved_threads,
    decisions: decisions.length ? decisions : null,
  };
  const tasks = (truthy(d.tasks) ? d.tasks : null) as PrTasks | null;
  const label = labelOf(gate, labels, d, policy);
  const comment = commentOf(triage, d, {
    draft: Boolean(record.draft),
    mergeable: base.mergeable as string | null | undefined,
    checksState: checks.state,
  });
  Object.assign(base, { tasks, label, comment, flags: flagsOf(label, comment, tasks, checks.state, read) });
  const out = dropNone(base) as unknown as PrRow;
  out.readiness = readinessOf({ ...out, allowed_methods: read ? allowedMethods(d.repo) : null }, policy);
  out.next = settleNext(out); // the auto-merge lane only when readiness says nothing is left
  out.group = groupOf(out);
  out.applies = rowApplies(out, policy);
  return out;
}

function rowApplies(r: PrRow, policy: Policy): PrRow["applies"] {
  return actionsView(policy)
    .map((a) => a.id)
    .filter((a) => applies(a, r, policy)[0]);
}

/** Head branches open in at least `minRepos` repositories: one change fanned out. */
export function batchHeadsOf(records: readonly PrRecord[], minRepos: number): Map<string, string[]> {
  const repos = new Map<string, Set<string>>();
  for (const r of records) {
    const head = str(r.head);
    if (head && !NOT_BATCH.test(head)) {
      const set = repos.get(head) ?? new Set<string>();
      set.add(str(r.repo).toLowerCase());
      repos.set(head, set);
    }
  }
  const out = new Map<string, string[]>();
  for (const [head, set] of repos) if (set.size >= minRepos) out.set(head, [...set].sort());
  return out;
}

/**
 * Every open pull request as one row, the fan-out batches, the groups and the counts. `records` are the list read's
 * pull requests; `details` the detail reads by record id; `indexKinds` kinds a reader classified by record id.
 */
export function build(
  records: readonly PrRecord[],
  details: Readonly<Record<string, PrDetail | null | undefined>>,
  policy: Policy,
  now: Date,
  indexKinds: PrIndexKinds = {},
): PrQueueBuild {
  const usable = records.filter((r) => typeof r === "object" && r !== null && truthy(r.repo) && truthy(r.number));
  const heads = batchHeadsOf(usable, policy.prs.batch_min_repos);
  const headSet = new Set(heads.keys());
  const idOf = (r: PrRecord) => str(r.id);
  const own = (map: Readonly<Record<string, unknown>>, id: string) => (Object.hasOwn(map, id) ? map[id] : undefined);
  const rows = usable.map((r) =>
    row(
      r,
      (own(details, idOf(r)) as PrDetail | null | undefined) || {},
      policy,
      now,
      headSet,
      (own(indexKinds, idOf(r)) as readonly string[] | undefined) ?? [],
    ),
  );
  const rank = (r: PrRow) =>
    [PR_WHO.indexOf(r.next.who), !r.gate.gated, String(r.repo).toLowerCase(), -Number(r.number)] as const;
  rows.sort((a, b) => cmpTuple(rank(a), rank(b)));
  const standing = standingView(policy);
  const active = standing.enabled ? standing.actions : [];
  const grouped = groupsOf(rows, active);
  const batches: PrBatch[] = [...heads.entries()]
    .sort((a, b) => cmpTuple([-a[1].length, a[0]], [-b[1].length, b[0]]))
    .map(([head, repos]) => {
      const members = rows.filter((r) => r.head === head);
      return {
        head,
        count: members.length,
        repos: repos.length,
        green: members.filter((r) => r.checks.state === "green" || r.checks.state === "skipped").length,
        gated: members.filter((r) => r.gate.gated).length,
        draft: members.filter((r) => r.draft).length,
        keys: members.map((r) => r.key),
      };
    });
  const count = <K extends string>(keys: readonly K[], test: (k: K) => (r: PrRow) => boolean) =>
    Object.fromEntries(keys.map((k) => [k, rows.filter(test(k)).length])) as Record<K, number>;
  const counts: PrCounts = {
    total: rows.length,
    who: count(PR_WHO, (w) => (r) => r.next.who === w),
    kinds: count(PR_KINDS, (k) => (r) => r.kinds.includes(k)),
    gated: rows.filter((r) => r.gate.gated).length,
    ungated: rows.filter((r) => !r.gate.gated).length,
    checks: count(PR_CHECK_STATES, (s) => (r) => r.checks.state === s),
    false_red: rows.filter((r) => r.checks.false_red).length,
    auto_mergeable: rows.filter((r) => r.auto_merge.ok).length,
    unread: rows.filter((r) => !r.read).length,
    triaged: rows.filter((r) => truthy(r.triage)).length,
    flags: count(PR_FLAGS, (f) => (r) => r.flags.includes(f)),
    tasks: {
      with: rows.filter((r) => truthy(r.tasks)).length,
      done: rows.reduce((n, r) => n + Number(r.tasks?.done ?? 0), 0),
      total: rows.reduce((n, r) => n + Number(r.tasks?.total ?? 0), 0),
    },
    repos_without_gate_label: new Set(rows.filter((r) => r.label.repo_has_label === false).map((r) => r.repo)).size,
    readiness: count(PR_VERDICTS, (v) => (r) => r.readiness.verdict === v),
    decisions: {
      open: rows.reduce((n, r) => n + openDecisions(r).length, 0),
      total: rows.reduce((n, r) => n + (r.decisions?.length ?? 0), 0),
    },
    groups: Object.fromEntries(grouped.map((g) => [g.id, g.count])),
  };
  return {
    schema: SCHEMA_IDS.prs,
    generated_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    rows,
    batches,
    groups: grouped,
    hygiene: hygieneOf(rows, policy, active),
    counts,
    standing,
    actions: actionsView(policy),
  };
}
