/**
 * The run controls (FR9): `run.rerun_failed` and `run.cancel`, each a plan action with its parameters, the state a
 * plan observes on the run (and the apply reads again), whether the run is eligible, the core's own description of
 * the effect (ids and states only, never GitHub text) and the REST request the apply makes.
 *
 * Ported from hub tools/console/github_link.py `ACTIONS` :633 and `act` :671 (the run subset) and
 * tools/console/web/src/api/ghdirect.ts `act` (the same validation), as plan items instead of direct writes.
 */
import { z } from "zod";
import { laneRerunNote, laneRerunRefusal } from "../lanes";
import type { ObservedValue, PlanAction, PlanItem, Run } from "../schemas";
import { checkNwo, positiveId } from "../validate";

/** The run plan actions, as PRD § 6 names them. */
export const RUN_PLAN_ACTIONS = ["run.rerun_failed", "run.cancel"] as const satisfies readonly PlanAction[];
export type RunPlanAction = (typeof RUN_PLAN_ACTIONS)[number];

/** Neither run control takes a parameter. */
export const RunActionParamsSchema = z.strictObject({});

/**
 * A run as the plan needs it: its id and number, the states the plan observes, and (for a directly dispatched run)
 * its workflow file read at its head commit, `null` when it could not be read (`laneRerunRefusal`).
 */
export type RunFacts = Pick<Run, "id" | "status" | "conclusion" | "run_attempt" | "head_sha" | "path" | "event"> &
  Partial<Pick<Run, "run_number" | "created_at">> & { source?: string | null };

/** How a person names a run: by its number, with its id second (`run #411 (id 90008)`), or by its id alone. */
export function runName(run: Pick<RunFacts, "id" | "run_number">): string {
  return typeof run.run_number === "number" && run.run_number > 0
    ? `run #${run.run_number} (id ${run.id})`
    : `run ${run.id}`;
}

/**
 * Conclusions whose failed jobs GitHub re-runs. Not `startup_failure`: no job ran, so there is no failed job to
 * re-run (only a re-run of the whole run would start it, which is not this action).
 */
export const RERUNNABLE_CONCLUSIONS: readonly string[] = ["failure", "cancelled", "timed_out"];
/** GitHub re-runs a workflow run, or its jobs, only up to 30 days after the run was created. */
export const RERUN_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * Why GitHub would refuse to re-run this run's failed jobs, or null when it would not: the run must have completed
 * with a conclusion whose failed jobs can run again, and be at most `RERUN_WINDOW_DAYS` old at `now`. `now` null
 * skips the age (a demo world frozen in time); a run whose creation time is unknown is left for GitHub to judge.
 */
export function rerunRefusal(
  run: Pick<RunFacts, "status" | "conclusion" | "created_at">,
  now: Date | null = null,
): string | null {
  if (run.status !== "completed") return `still ${run.status ?? "unknown"}: nothing to re-run yet`;
  if (run.conclusion === "startup_failure") {
    return "it failed to start (startup_failure): no job ran, so there is no failed job to re-run";
  }
  if (!RERUNNABLE_CONCLUSIONS.includes(String(run.conclusion))) {
    return `concluded ${run.conclusion ?? "unknown"}: no failed job to re-run`;
  }
  const created = run.created_at ? Date.parse(run.created_at) : Number.NaN;
  if (now !== null && !Number.isNaN(created) && now.getTime() - created > RERUN_WINDOW_DAYS * DAY_MS) {
    const days = Math.floor((now.getTime() - created) / DAY_MS);
    return `started ${days} days ago: GitHub re-runs a run only within ${RERUN_WINDOW_DAYS} days`;
  }
  return null;
}

/** The REST call an operation makes. */
export interface RunRequest {
  method: "POST";
  path: string;
}

export interface RunActionDescriptor {
  action: RunPlanAction;
  /** The plan's title. */
  title: string;
  /** The button and confirm verb. */
  verb: string;
  /** GitHub's success statuses for the request. */
  okStatuses: readonly number[];
  params: typeof RunActionParamsSchema;
  /** The state the plan is made against and the apply re-reads: a change here refuses the apply (409). */
  observe(run: RunFacts): Record<string, ObservedValue>;
  /** Whether the run can take the action at `now` (null: its age is not judged), and why not. */
  eligible(run: RunFacts, now?: Date | null): { do: true } | { do: false; skip: string };
  /** The effect, from ids and states only. */
  describe(repo: string, run: RunFacts): string;
  request(repo: string, runId: number): RunRequest;
}

function observe(run: RunFacts): Record<string, ObservedValue> {
  return {
    status: run.status ?? null,
    conclusion: run.conclusion ?? null,
    run_attempt: run.run_attempt,
    head_sha: run.head_sha,
  };
}

function runPath(repo: string, runId: number, verb: string): string {
  checkNwo(repo);
  const id = positiveId(runId, "run_id");
  return `/repos/${repo}/actions/runs/${id}/${verb}`;
}

export const RUN_ACTIONS: Readonly<Record<RunPlanAction, RunActionDescriptor>> = {
  "run.rerun_failed": {
    action: "run.rerun_failed",
    title: "Re-run failed jobs",
    verb: "Re-run failed jobs",
    okStatuses: [201],
    params: RunActionParamsSchema,
    observe,
    eligible(run, now = null) {
      const refused = rerunRefusal(run, now);
      if (refused) return { do: false, skip: refused };
      const lane = laneRerunRefusal(run);
      if (lane) return { do: false, skip: lane };
      return { do: true };
    },
    describe(repo, run) {
      return `Re-run the failed jobs of ${runName(run)} in ${repo} (attempt ${run.run_attempt}, concluded ${run.conclusion ?? "unknown"})`;
    },
    request(repo, runId) {
      return { method: "POST", path: runPath(repo, runId, "rerun-failed-jobs") };
    },
  },
  "run.cancel": {
    action: "run.cancel",
    title: "Cancel runs",
    verb: "Cancel",
    okStatuses: [202],
    params: RunActionParamsSchema,
    observe,
    eligible(run) {
      if (run.status === "completed") {
        return { do: false, skip: `already completed (concluded ${run.conclusion ?? "unknown"}): nothing to cancel` };
      }
      return { do: true };
    },
    describe(repo, run) {
      return `Cancel ${runName(run)} in ${repo} (${run.status ?? "unknown"}, attempt ${run.run_attempt})`;
    },
    request(repo, runId) {
      return { method: "POST", path: runPath(repo, runId, "cancel") };
    },
  },
};

export function isRunAction(action: string): action is RunPlanAction {
  return (RUN_PLAN_ACTIONS as readonly string[]).includes(action);
}

/** A run's stable key in a plan: `owner/name/runs/<id>`. */
export function runKey(repo: string, runId: number): string {
  return `${repo}/runs/${runId}`;
}

/**
 * One plan operation on one run, as stored: the target, whether it is done, what was observed and the request.
 * `now` is the time GitHub's own windows are judged at (null: not judged).
 */
export function runPlanItem(action: RunPlanAction, repo: string, run: RunFacts, now: Date | null = null): PlanItem {
  const d = RUN_ACTIONS[action];
  checkNwo(repo);
  const id = positiveId(run.id, "run_id");
  const verdict = d.eligible(run, now);
  const item: PlanItem = {
    key: runKey(repo, id),
    target: { repo, kind: "run", id },
    do: verdict.do,
    observed: d.observe(run),
    description: d.describe(repo, run),
    request: d.request(repo, id),
  };
  if (!verdict.do) item.skip = verdict.skip;
  if (typeof run.run_number === "number" && run.run_number > 0) item.number = run.run_number;
  return item;
}

/** Why a run in a re-run plan is re-run without proof that it calls no Claude lane (for the plan's warnings), or null. */
export function runPlanNote(
  action: RunPlanAction,
  repo: string,
  run: RunFacts,
  now: Date | null = null,
): string | null {
  if (action !== "run.rerun_failed" || !RUN_ACTIONS[action].eligible(run, now).do) return null;
  const why = laneRerunNote(run);
  return why ? `${runName(run)} in ${repo}: ${why}` : null;
}

/** The plan's title and description from its items (counts and ids only). */
export function runPlanSummary(
  action: RunPlanAction,
  items: readonly PlanItem[],
): { title: string; description: string } {
  const todo = items.filter((i) => i.do).length;
  const skipped = items.length - todo;
  const noun = `${todo} run${todo === 1 ? "" : "s"}`;
  const tail = skipped ? `; ${skipped} skipped` : "";
  return action === "run.rerun_failed"
    ? { title: RUN_ACTIONS[action].title, description: `Re-run the failed jobs of ${noun}${tail}` }
    : { title: RUN_ACTIONS[action].title, description: `Cancel ${noun}${tail}` };
}
