/**
 * One rule for reading a commit's checks, shared by everything that calls a pull request green or red: a
 * CANCELLED check run is set aside when a later run of the same check (same workflow name, same check name) on
 * the same commit exists. That later run is the check's verdict and is still judged; every other row is judged
 * as it stands, so a later pass never hides a failure, only a cancellation.
 *
 * Why: a workflow that cancels in progress on every `labeled` event leaves one CANCELLED row per label burst in
 * the rollup, and GitHub's own rollup state counts each one as a FAILURE.
 *
 * Ported from hub tools/check_rollup.py (`current`, `verdict`, `corrected_state`) and tools/weekly/closeout.py
 * `checks_green` :441. Pure functions over rows another module fetched.
 */
import { get, isoMicros, isRecord, type Loose, str } from "./py";

/** What GraphQL must select inside `statusCheckRollup{ … }` for `correctedState` to look past GitHub's state. */
export const ROLLUP_FIELDS =
  "state contexts(first:100){ pageInfo{ hasNextPage } nodes{ __typename " +
  "... on CheckRun{ name status conclusion startedAt completedAt " +
  "checkSuite{ workflowRun{ workflow{ name } } } } " +
  "... on StatusContext{ context state } } }";

/** Check-run conclusions that do not fail a commit, as on GitHub. */
export const ROLLUP_PASSING = ["SUCCESS", "SKIPPED", "NEUTRAL"] as const;
/** A check run in one of these states has not started, so it can only start after a run that has. */
export const ROLLUP_NOT_STARTED = ["QUEUED", "REQUESTED", "WAITING", "PENDING"] as const;

/** A rollup state, as GitHub spells it. */
export type RollupState = "SUCCESS" | "PENDING" | "FAILURE";

function up(value: unknown): string {
  return str(value).toUpperCase();
}

/**
 * A commit status (a context with a state), not a check run. `gh pr view` flattens the rollup and drops the type
 * name on some rows, so a row with a state and no conclusion is a status too.
 */
export function isStatusRow(row: Loose): boolean {
  return row.__typename === "StatusContext" || (Object.hasOwn(row, "state") && !Object.hasOwn(row, "conclusion"));
}

/**
 * The workflow a check run belongs to: `workflowName` as `gh pr view` flattens it, or the GraphQL path. Empty for a
 * check run no workflow made (a third-party app), which is never set aside.
 */
export function workflowName(row: Loose): string {
  let name: unknown = row.workflowName;
  if (!name) {
    let node: unknown = row;
    for (const key of ["checkSuite", "workflowRun", "workflow"]) node = isRecord(node) ? node[key] : undefined;
    name = get(node, "name");
  }
  return typeof name === "string" ? name : "";
}

function stamp(value: unknown): number | null {
  return isoMicros(value);
}

/**
 * Did `row` start after `than`? Ordered by `startedAt`, then `completedAt` within the same second (GitHub stamps
 * whole seconds, and a label burst starts several runs in one). A row that cannot be placed is never later, so an
 * unreadable timestamp keeps the cancelled row in the verdict.
 */
function later(row: Loose, than: Loose): boolean {
  const began = stamp(than.startedAt);
  if (began === null) return false;
  const start = stamp(row.startedAt);
  if (start === null) return (ROLLUP_NOT_STARTED as readonly string[]).includes(up(row.status));
  if (start !== began) return start > began;
  const ended = stamp(than.completedAt);
  const end = stamp(row.completedAt);
  if (ended === null) return false;
  if (end === null) return !["COMPLETED", ""].includes(up(row.status));
  return end > ended;
}

/**
 * (the rows that speak for the commit, the cancelled runs set aside). A CANCELLED check run is set aside when a
 * later run of the same check, by workflow and name, is in the rollup; the latest run of a check is never set
 * aside, so no check drops out of the verdict. Order is kept, and the rows are the objects passed in.
 */
export function currentRows(rows: readonly unknown[] | null | undefined): [Loose[], Loose[]] {
  const all = (rows ?? []).filter(isRecord);
  const runs = new Map<string, Loose[]>();
  const keyOf = (r: Loose): string | null => {
    const wf = workflowName(r);
    return !isStatusRow(r) && wf && typeof r.name === "string" && r.name ? `${wf}\u0000${r.name}` : null;
  };
  for (const r of all) {
    const key = keyOf(r);
    if (key !== null) runs.set(key, [...(runs.get(key) ?? []), r]);
  }
  const aside = all.filter((r) => {
    if (isStatusRow(r) || up(r.conclusion) !== "CANCELLED") return false;
    const name = typeof r.name === "string" ? r.name : null;
    const peers = name === null ? [] : (runs.get(`${workflowName(r)}\u0000${name}`) ?? []);
    return peers.some((o) => o !== r && later(o, r));
  });
  return [all.filter((r) => !aside.includes(r)), aside];
}

/**
 * A rollup state from rows already judged current: FAILURE when one failed, PENDING when one is still running or
 * waiting, SUCCESS when every one finished without failing, null for no rows.
 */
export function rollupVerdict(rows: readonly unknown[]): RollupState | null {
  const all = rows.filter(isRecord);
  if (!all.length) return null;
  let pending = false;
  for (const r of all) {
    if (isStatusRow(r)) {
      const state = up(r.state);
      if (state === "PENDING" || state === "EXPECTED") pending = true;
      else if (state !== "SUCCESS") return "FAILURE";
    } else if (up(r.status) !== "COMPLETED") {
      pending = true;
    } else if (!(ROLLUP_PASSING as readonly string[]).includes(up(r.conclusion))) {
      return "FAILURE";
    }
  }
  return pending ? "PENDING" : "SUCCESS";
}

/**
 * GitHub's rollup state for a commit (`statusCheckRollup` read with ROLLUP_FIELDS), less the cancelled runs a
 * later run of the same check superseded: FAILURE or ERROR becomes SUCCESS or PENDING when those runs were all that
 * failed. Any other state is GitHub's, unchanged, and so is any state whose contexts were not read in full: this
 * only ever takes back a red it can prove was a superseded cancellation.
 */
export function correctedState(rollup: unknown): unknown {
  if (!isRecord(rollup)) return null;
  const state = rollup.state;
  if (state !== "FAILURE" && state !== "ERROR") return state ?? null;
  const contexts = rollup.contexts;
  if (!isRecord(contexts) || get(contexts.pageInfo, "hasNextPage") !== false) return state;
  const nodes = contexts.nodes;
  if (!Array.isArray(nodes)) return state;
  const [keep, aside] = currentRows(nodes);
  if (!aside.length) return state;
  const judged = rollupVerdict(keep);
  return judged === null || judged === "FAILURE" ? state : judged;
}

/**
 * Every check finished, none failed, and at least one succeeded. A skipped or neutral check does not fail the pull
 * request, as on GitHub, but it proves nothing either: a pull request whose every check was skipped is not green.
 * Anything still running is not green. A cancelled run a later run of the same check superseded is set aside first;
 * a cancelled run nothing superseded still fails (hub closeout.py `checks_green` :441).
 */
export function checksGreen(rollup: unknown): [boolean, string] {
  const [rows, aside] = currentRows(Array.isArray(rollup) ? rollup : []);
  if (!rows.length) return [false, "no check ran on it"];
  let passed = 0;
  for (const c of rows) {
    const name = str(c.name) || str(c.context) || "a check";
    if (isStatusRow(c)) {
      if (up(c.state) !== "SUCCESS") return [false, `${name} is ${str(c.state) || "unknown"}`];
      passed += 1;
      continue;
    }
    if (up(c.status) !== "COMPLETED") return [false, `${name} has not finished`];
    const conclusion = up(c.conclusion);
    if (!(ROLLUP_PASSING as readonly string[]).includes(conclusion)) {
      return [false, `${name} concluded ${str(c.conclusion) || "unknown"}`];
    }
    if (conclusion === "SUCCESS") passed += 1;
  }
  if (!passed) return [false, "no check succeeded on it: every one was skipped"];
  const note = aside.length
    ? ` (${aside.length} cancelled run${aside.length > 1 ? "s" : ""} superseded by a later run)`
    : "";
  return [true, `${rows.length} checks green${note}`];
}
