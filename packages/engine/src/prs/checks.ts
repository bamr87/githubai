/**
 * The checks on a pull request's head commit, one row per check with superseded runs set aside, and the rows as
 * one state (FR18). A CANCELLED run followed by a SUCCESS of the same check is green, while an earlier failure
 * still counts (the rule of ./rollup.ts), so the queue is never looser than the gate.
 *
 * Ported from hub tools/fleetcore/prqueue.py `_check_state` :183, `collapse_checks` :214, `checks_summary` :253 and
 * `rollup_for_gate` :270.
 */
import { PR_CHECK_STATES, type PrCheckRun, type PrCheckState, type PrChecks } from "../schemas";
import { cmpTuple, get, isRecord, type Loose, or, pyStr, str, truthy } from "./py";

/** A commit status of this name is the merge-readiness report's own and never one of the checks it reports on. */
export const READINESS_CONTEXT = "Merge readiness";

const CANCELLED = new Set(["CANCELLED", "STALE"]);
const PASSING = new Set(["SUCCESS"]);
const NEUTRAL = new Set(["SKIPPED", "NEUTRAL"]);

/** One context of GitHub's `statusCheckRollup`: a CheckRun or a StatusContext, as GraphQL or `gh` returns it. */
export interface CheckContext {
  __typename?: string;
  name?: string | null;
  context?: string | null;
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt?: string | null;
  detailsUrl?: string | null;
  targetUrl?: string | null;
  workflowName?: string | null;
  checkSuite?: {
    workflowRun?: {
      databaseId?: number | null;
      event?: string | null;
      workflow?: { name?: string | null } | null;
    } | null;
  } | null;
}

/** A row in the shape closeout's live gate reads (./gate.ts `gateVerdict`). */
export type GateRollupRow =
  | { __typename: "StatusContext"; context: string; state: string }
  | { __typename: "CheckRun"; name: string; status: string; conclusion: string };

function checkState(kind: "check" | "status", status: string, conclusion: string): PrCheckState {
  if (kind === "status") {
    if (conclusion === "SUCCESS") return "green";
    if (conclusion === "PENDING" || conclusion === "EXPECTED") return "pending";
    return "failing";
  }
  if (status && status !== "COMPLETED") return "pending";
  if (PASSING.has(conclusion)) return "green";
  if (NEUTRAL.has(conclusion)) return "skipped";
  if (CANCELLED.has(conclusion)) return "cancelled";
  if (conclusion === "ACTION_REQUIRED") return "action_required";
  return "failing"; // FAILURE, TIMED_OUT, STARTUP_FAILURE and anything unknown: not a pass
}

function workflowRunOf(c: Loose): Loose {
  const run = get(c.checkSuite, "workflowRun");
  return isRecord(run) ? run : {};
}

function workflowOf(c: Loose): string {
  if (truthy(c.workflowName)) return pyStr(c.workflowName); // `gh pr view --json statusCheckRollup`
  return str(get(workflowRunOf(c).workflow, "name")); // the GraphQL rollup
}

function runIdOf(c: Loose): number | null {
  const id = workflowRunOf(c).databaseId;
  if (typeof id === "number" && Number.isInteger(id)) return id;
  const m = /\/actions\/runs\/(\d+)/.exec(str(c.detailsUrl) || str(c.targetUrl));
  return m ? Number(m[1]) : null;
}

interface Draft {
  name: string;
  workflow: string;
  kind: "check" | "status";
  status: string;
  conclusion: string;
  state: PrCheckState;
  at: string | null;
  url: unknown;
  run_id: number | null;
  event: unknown;
  order: number;
  superseded?: number;
  earlier?: boolean;
}

/**
 * Every check on the head commit, with superseded runs set aside. A check run's key is its workflow and its name, a
 * status context's its context; the latest is the one that finished (or started) last and always counts. An earlier
 * run is set aside only when it cannot change the verdict: a CANCELLED (or STALE) run, or a pass, followed by a
 * later run of the same check. An earlier failure still counts even when a later run passed. `superseded` counts
 * the runs set aside; a kept earlier run carries `earlier: true`.
 */
export function collapseChecks(contexts: readonly unknown[] | null | undefined): PrCheckRun[] {
  const groups = new Map<string, Draft[]>();
  const usable = (contexts ?? []).filter((x): x is Loose => isRecord(x) && x.context !== READINESS_CONTEXT);
  usable.forEach((c, order) => {
    const isStatus =
      c.__typename === "StatusContext" ||
      (Object.hasOwn(c, "context") && !Object.hasOwn(c, "conclusion") && !Object.hasOwn(c, "name"));
    let row: Draft;
    if (isStatus) {
      row = {
        name: str(c.context) || "a status",
        workflow: "",
        kind: "status",
        status: "COMPLETED",
        conclusion: str(c.state).toUpperCase(),
        state: "failing",
        at: str(c.createdAt) || null,
        url: null,
        run_id: null,
        event: null,
        order,
      };
    } else {
      let at = str(c.completedAt) || str(c.startedAt);
      if (at.startsWith("0001-")) at = str(c.startedAt); // gh prints the zero time for a run that has not finished
      row = {
        name: str(c.name) || "a check",
        workflow: workflowOf(c),
        kind: "check",
        status: str(c.status).toUpperCase(),
        conclusion: str(c.conclusion).toUpperCase(),
        state: "failing",
        at: at || null,
        url: null,
        run_id: null,
        event: null,
        order,
      };
    }
    row.state = checkState(row.kind, row.status, row.conclusion);
    row.url = or<unknown>(c.detailsUrl, c.targetUrl, null);
    row.run_id = runIdOf(c);
    row.event = workflowRunOf(c).event ?? null;
    const key = JSON.stringify([row.kind, row.workflow.toLowerCase(), row.name.toLowerCase()]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  });
  const rows: Draft[] = [];
  for (const runs of groups.values()) {
    runs.sort((a, b) => cmpTuple([a.at ?? "", a.order], [b.at ?? "", b.order]));
    const last = runs[runs.length - 1] as Draft;
    const kept = runs
      .slice(0, -1)
      .filter((r) => !["cancelled", "green", "skipped"].includes(r.state))
      .map((r) => ({ ...r, earlier: true }));
    last.superseded = runs.length - 1 - kept.length;
    rows.push(last, ...kept);
  }
  const rank = (r: Draft) =>
    [PR_CHECK_STATES.indexOf(r.state), r.workflow.toLowerCase(), r.name.toLowerCase(), Boolean(r.earlier)] as const;
  rows.sort((a, b) => cmpTuple(rank(a), rank(b)));
  return rows.map((r) => {
    const out: Loose = {};
    for (const [key, value] of Object.entries(r)) {
      if (key !== "order" && value !== null && value !== undefined) out[key] = value;
    }
    return out as PrCheckRun;
  });
}

function labelOf(c: PrCheckRun): string {
  const label = c.workflow && c.workflow.toLowerCase() !== c.name.toLowerCase() ? `${c.workflow} / ${c.name}` : c.name;
  return label + (c.earlier ? " (an earlier run)" : "");
}

/** The states from worst to best: the summary is the worst state any check is in. */
const WORST_FIRST: readonly PrCheckState[] = ["failing", "action_required", "cancelled", "pending", "green", "skipped"];

/** GitHub's rollup state as the queue's: what the checks that were not read can at best be. */
const ROLLUP_FLOOR: Readonly<Record<string, PrCheckState>> = {
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
  SUCCESS: "green",
};

/** How much of the head commit's checks a detail read holds (`PrDetail.contexts_complete`, `contexts_total`). */
export interface ContextsRead {
  /** False when GitHub had more checks than were read; absent or null reads as complete (the hub's records). */
  complete?: boolean | null;
  /** How many were read. */
  read?: number | null;
  /** GitHub's count. */
  total?: number | null;
}

const rankOf = (s: PrCheckState): number => {
  const i = WORST_FIRST.indexOf(s);
  return i < 0 ? WORST_FIRST.length : i;
};

/**
 * The collapsed checks as one state, and the names in each. `false_red` says GitHub's own rollup is red only
 * because of runs a later run superseded. When the read did not hold every check (`contexts.complete === false`),
 * GitHub's rollup is the floor: a FAILURE or ERROR rollup is failing whatever the checks read say, PENDING is at best
 * pending, an unknown rollup at best pending, and `false_red` is never claimed, because a red can be proven a
 * superseded cancellation only from every check (the guard of hub tools/check_rollup.py `corrected_state`).
 */
export function checksSummary(
  collapsed: readonly PrCheckRun[],
  rollup: string | null = null,
  contexts: ContextsRead = {},
): PrChecks {
  const by = Object.fromEntries(PR_CHECK_STATES.map((s) => [s, [] as string[]])) as Record<PrCheckState, string[]>;
  for (const c of collapsed) by[c.state].push(labelOf(c));
  const seen = WORST_FIRST.find((s) => by[s].length > 0) ?? "none";
  const superseded = collapsed.reduce((n, c) => n + (c.superseded ?? 0), 0);
  const incomplete = contexts.complete === false;
  let state: PrCheckState = seen;
  if (incomplete) {
    const floor = ROLLUP_FLOOR[String(rollup ?? "").toUpperCase()] ?? "pending";
    if (rankOf(floor) < rankOf(state)) state = floor;
    if (state !== seen && (state === "failing" || state === "pending") && !by[state].length) {
      const read = contexts.read ?? collapsed.length;
      const more = typeof contexts.total === "number" && contexts.total > read ? `${contexts.total - read}` : "more";
      by[state].push(`${more} check(s) past the ${read} read (GitHub's rollup: ${rollup || "unknown"})`);
    }
  }
  const out: PrChecks = {
    state,
    rollup,
    total: collapsed.length,
    superseded,
    failing: by.failing,
    cancelled: by.cancelled,
    pending: by.pending,
    action_required: by.action_required,
    green: by.green.length,
    skipped: by.skipped.length,
    false_red:
      !incomplete && (rollup === "FAILURE" || rollup === "ERROR") && (state === "green" || state === "skipped"),
  };
  if (incomplete) {
    out.incomplete = true;
    if (typeof contexts.read === "number") out.contexts_read = contexts.read;
    if (typeof contexts.total === "number") out.contexts_total = contexts.total;
  }
  return out;
}

/**
 * The row the live gate reads for the checks a detail read did not hold, or null when it held every one (or GitHub's
 * rollup says they all passed): a failing or pending status in their place, so `checksGreen` never passes on a
 * first page alone.
 */
export function unreadContextsRow(detail: { contexts_complete?: boolean | null; rollup?: string | null }) {
  if (detail.contexts_complete !== false) return null;
  const rollup = String(detail.rollup ?? "").toUpperCase();
  if (rollup === "SUCCESS") return null;
  const state = rollup === "FAILURE" || rollup === "ERROR" ? rollup : "PENDING";
  return { __typename: "StatusContext" as const, context: "a check past the first page", state };
}

/**
 * The collapsed checks in the shape the live gate reads (./rollup.ts `checksGreen` through ./gate.ts), so the
 * gate's own verdict runs on them: superseded runs are already gone.
 */
export function rollupForGate(collapsed: readonly PrCheckRun[]): GateRollupRow[] {
  return collapsed.map((c) =>
    c.kind === "status"
      ? { __typename: "StatusContext", context: c.name, state: c.conclusion }
      : { __typename: "CheckRun", name: c.name, status: c.status, conclusion: c.conclusion },
  );
}
