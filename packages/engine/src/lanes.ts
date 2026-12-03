/**
 * The lane dispatch denylist (constitution I7): no githubai surface dispatches the implement or auto-merge lanes
 * directly, by `workflow_dispatch` or `repository_dispatch`. A manual dispatch of those lanes skips their kill
 * switch (`.github/workflows/claude-implement.yml` `if:`), so lane controls are label plans made as the user, and
 * every transport asks this module before it dispatches or re-runs anything.
 *
 * A workflow is a lane when its file is one of `LANE_WORKFLOW_FILES`, or when it calls one of the lanes' reusable
 * workflows (`bamr87/githubai/.github/workflows/claude-implement.yml` or `claude-auto-merge.yml`, from any owner,
 * fork or local path, at any ref). A `repository_dispatch` is a lane dispatch when its type is one of
 * `LANE_DISPATCH_TYPES`. The denylist only refuses: it never decides that something else is safe to dispatch.
 */
import { parse } from "yaml";

/** The lanes' workflow files, as `setup/install.sh` installs them in a repository and as githubai holds them. */
export const LANE_WORKFLOW_FILES = ["claude-implement.yml", "claude-auto-merge.yml"] as const;
/** The reusable workflows the lanes' callers use. */
export const LANE_REUSABLE_WORKFLOWS = [
  "bamr87/githubai/.github/workflows/claude-implement.yml",
  "bamr87/githubai/.github/workflows/claude-auto-merge.yml",
] as const;
/** The `repository_dispatch` types the app-mode dispatcher routes into those lanes. */
export const LANE_DISPATCH_TYPES = ["githubai-implement", "githubai-auto-merge"] as const;
/** Caller files that route `repository_dispatch` into the lanes (template/workflows/claude-dispatch.yml). */
export const LANE_DISPATCHER_FILES = ["claude-dispatch.yml"] as const;

const LANE_FILE_RX = /^claude-(?:implement|auto-merge)\.ya?ml$/i;
const DISPATCHER_FILE_RX = /^claude-dispatch\.ya?ml$/i;
const LANE_USES_RX = /(?:^|\/)\.github\/workflows\/claude-(?:implement|auto-merge)\.ya?ml(?:@|$)/i;
const USES_LINE_RX = /^[ \t]*(?:-[ \t]+)?uses[ \t]*:[ \t]*["']?([^"'\s#]+)/gm;

function basename(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? "";
}

/** Whether a workflow file (a path or a name) is one of the lanes'. */
export function isLaneWorkflowFile(path: string | null | undefined): boolean {
  return typeof path === "string" && LANE_FILE_RX.test(basename(path.split("@")[0] ?? ""));
}

/** Whether a `uses:` reference calls a lane's reusable workflow (any owner, fork or local path, any ref). */
export function isLaneUses(ref: string | null | undefined): boolean {
  return typeof ref === "string" && LANE_USES_RX.test(ref.trim());
}

/**
 * The `uses:` references in a workflow's source that call a lane: the jobs' `uses:` as YAML reads them, and every
 * `uses:` line as text, so a file YAML cannot read is still searched.
 */
export function laneUsesIn(source: string | null | undefined): string[] {
  const text = String(source ?? "");
  const found = new Set<string>();
  try {
    const doc: unknown = parse(text);
    const jobs = typeof doc === "object" && doc !== null ? (doc as Record<string, unknown>).jobs : undefined;
    if (typeof jobs === "object" && jobs !== null) {
      for (const job of Object.values(jobs as Record<string, unknown>)) {
        const uses = typeof job === "object" && job !== null ? (job as Record<string, unknown>).uses : undefined;
        if (typeof uses === "string" && isLaneUses(uses)) found.add(uses.trim());
      }
    }
  } catch {
    // An unreadable file is searched as text below.
  }
  for (const m of text.matchAll(USES_LINE_RX)) {
    const ref = m[1] ?? "";
    if (isLaneUses(ref)) found.add(ref);
  }
  return [...found];
}

/** A dispatch a surface is about to send. */
export type LaneDispatch =
  | { kind: "workflow_dispatch"; path?: string | null; source?: string | null }
  | { kind: "repository_dispatch"; event_type: string };

/** Why the dispatch is refused as a lane dispatch, or null when the denylist does not refuse it. */
export function laneRefusal(dispatch: LaneDispatch): string | null {
  if (dispatch.kind === "repository_dispatch") {
    const type = String(dispatch.event_type ?? "")
      .trim()
      .toLowerCase();
    return (LANE_DISPATCH_TYPES as readonly string[]).includes(type)
      ? `${type} dispatches a Claude lane directly; apply the lane's label as a plan instead`
      : null;
  }
  if (isLaneWorkflowFile(dispatch.path)) {
    return `${basename(String(dispatch.path))} is a Claude lane: a manual dispatch skips its kill switch; apply its label as a plan instead`;
  }
  const uses = laneUsesIn(dispatch.source);
  if (uses.length) {
    return `this workflow calls a Claude lane (${uses[0]}): a manual dispatch skips its kill switch; apply its label as a plan instead`;
  }
  return null;
}

/** Whether the dispatch is a lane dispatch the denylist refuses. */
export function isLaneDispatch(dispatch: LaneDispatch): boolean {
  return laneRefusal(dispatch) !== null;
}

/** A `claude-*` workflow file: the name githubai's lanes, their dispatcher and its other workflows carry. */
const CLAUDE_FILE_RX = /^claude-[^/]*\.ya?ml$/i;

/**
 * A run as the re-run check reads it. `source` is the run's workflow file read at the run's head commit: a string
 * when it was read, `null` (or absent) when it could not be.
 */
export interface RerunFacts {
  path?: string | null;
  event?: string | null;
  source?: string | null;
}

function isDirect(run: RerunFacts): boolean {
  return run.event === "workflow_dispatch" || run.event === "repository_dispatch";
}

function runFile(run: RerunFacts): string {
  return basename(String(run.path ?? "").split("@")[0] ?? "");
}

/**
 * Why re-running this run is refused, or null. A re-run keeps the run's event: re-running a lane's (or the lane
 * dispatcher's) `workflow_dispatch` or `repository_dispatch` run is the same direct dispatch, so it is refused;
 * a lane run its label started re-runs under the kill switch and is allowed.
 *
 * A file that is no lane by its name may still call one (`ai-implement.yml` whose job `uses:` the implement lane), so
 * its source, read at the run's head commit, is checked as a dispatch is (`isLaneDispatch`). When it could not be
 * read, a `claude-*` file is refused (nothing proves it safe and its name is a lane's) and any other is allowed;
 * `laneRerunNote` says why, for the plan to record.
 */
export function laneRerunRefusal(run: RerunFacts): string | null {
  if (!isDirect(run)) return null;
  const file = runFile(run);
  if (LANE_FILE_RX.test(file) || DISPATCHER_FILE_RX.test(file)) {
    return `a ${run.event} run of a Claude lane (${file}): re-running it dispatches the lane directly`;
  }
  if (typeof run.source === "string") {
    if (!isLaneDispatch({ kind: "workflow_dispatch", path: run.path ?? null, source: run.source })) return null;
    const uses = laneUsesIn(run.source)[0] ?? "a lane's reusable workflow";
    return `a ${run.event} run of ${file}, which calls a Claude lane (${uses}): re-running it dispatches the lane directly`;
  }
  if (CLAUDE_FILE_RX.test(file)) {
    return `a ${run.event} run of ${file}: its workflow file could not be read to show it calls no Claude lane, and its name is a lane's`;
  }
  return null;
}

/**
 * Why a directly dispatched run is re-run without proof that it calls no lane, or null when there is nothing to say:
 * its workflow file could not be read at its head commit and its name is no lane's.
 */
export function laneRerunNote(run: RerunFacts): string | null {
  if (!isDirect(run) || typeof run.source === "string" || laneRerunRefusal(run) !== null) return null;
  return `${runFile(run) || "its workflow file"} could not be read at the run's head commit, so githubai could not check that it calls no Claude lane; its name is no lane's, so the re-run is allowed`;
}
