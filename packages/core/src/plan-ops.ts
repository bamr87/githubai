/**
 * The plan protocol on GitHub (constitution I1, I2; FR9, FR26, FR28): make a plan from the targets' live state,
 * show it with the display text read live, and apply it only after a person's confirm, re-checking the acting
 * user's push permission and every target's state against GitHub, within the caps and one write slot per
 * workspace, writing with the acting user's own token and auditing each operation.
 *
 * The rules (identity, caps, expiry, what moved) are the engine's (packages/engine/src/plan.ts); this module reads
 * and writes GitHub and the store around them.
 *
 * Ported from hub tools/console/pr_queue.py `plan` :794 and `apply` :947-1027 (re-plan from live state, refuse a plan
 * that moved naming what moved, run each operation once, audit each), tools/console/gh_projects_write.py `plan` :133
 * and `apply` :168 (the confirm, the 50 and 200 caps, the audit line per operation) and tools/console/core_jobs.py
 * `_remote_lock` :245 (one GitHub-writing job at a time, here one per workspace through the store).
 *
 * A shared bring-your-own-token core serves anyone with a GitHub token, so neither store grows without a bound per
 * caller: a login holds at most `MAX_PENDING_PLANS` pending plans (429 past it), and refused applies count toward the
 * workspace's hourly cap, which is checked before anything is read or recorded.
 */
import {
  type AuditRow,
  buildPlan,
  checkApplyPreconditions,
  checkHourlyCap,
  compareObserved,
  type ErrorCode,
  hourWindowStart,
  isExpired,
  isRunAction,
  movedRefusal,
  noPlan,
  type ObservedValue,
  type Plan,
  type PlanApplyItemResult,
  type PlanApplyResult,
  type PlanCreateRequest,
  type PlanItem,
  type PlanItemView,
  PlanRefusalError,
  type PlanState,
  type PlanView,
  type Policy,
  RUN_ACTIONS,
  type Run,
  type RunPlanAction,
  runKey,
  runPlanItem,
  runPlanNote,
  runPlanSummary,
  sameLogin,
  splitNwo,
  type Via,
} from "@bamr87/githubai-engine";
import { type GithubClient, ghPath, isGithubError, isGlobalFailure } from "@bamr87/githubai-github";
import { CoreError, githubRefusal } from "./errors";
import type { Identity } from "./http";
import { isTargetRefusal, readRun, readRunAt } from "./run-reads";
import type { AuditSink, Logger, Store } from "./types";

/** How long the workspace's write slot is held at most: 50 operations, each a few seconds. */
export const WRITE_SLOT_TTL_MS = 5 * 60 * 1000;
/** The most plans one login keeps pending (not applied, not expired): past it, a new plan is refused with 429. */
export const MAX_PENDING_PLANS = 50;
/** Reads of a plan's targets in flight at once. */
const READ_CONCURRENCY = 6;

export function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** `fn` over `items`, at most `limit` at a time, results in order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/**
 * Whether the acting user may push to each repository, read live (GitHub's own `permissions.push`, constitution I1).
 * A repository GitHub hides or refuses is `false`; one that could not be read for another reason is `null`, unless
 * `strict`, when the failure is thrown (the apply never writes on an unknown).
 */
export async function pushPermissions(
  gh: GithubClient,
  repos: readonly string[],
  opts: { fresh?: boolean; strict?: boolean } = {},
): Promise<Map<string, boolean | null>> {
  const unique = [...new Set(repos)];
  const answers = await mapLimit(unique, READ_CONCURRENCY, async (repo): Promise<boolean | null> => {
    const [owner, name] = splitNwo(repo) ?? [];
    if (!owner || !name) return false;
    try {
      const res = await gh.rest<Record<string, unknown>>("GET", ghPath`/repos/${owner}/${name}`, {
        etag: !opts.fresh,
      });
      const perms = res.data?.permissions;
      return typeof perms === "object" && perms !== null && (perms as Record<string, unknown>).push === true;
    } catch (error) {
      if (isGithubError(error) && (error.notFound || error.permission)) return false;
      if (opts.strict) throw error;
      return null;
    }
  });
  return new Map(unique.map((r, i) => [r, answers[i] ?? null]));
}

/** The events whose re-run is the same direct dispatch (constitution I7). */
const DIRECT_EVENTS = new Set(["workflow_dispatch", "repository_dispatch"]);

function utf8FromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

/**
 * A run's workflow file as it was at the run's head commit, read through the client (so the lane check sees what a
 * re-run would run), or null when it cannot be read: a dynamic workflow, a hidden repository, a path that is not one.
 */
export async function workflowSource(gh: GithubClient, repo: string, run: Run): Promise<string | null> {
  const [owner, name] = splitNwo(repo) ?? [];
  const segments = String(run.path ?? "")
    .split("@")[0]
    ?.split("/") ?? [""];
  if (!owner || !name || !run.head_sha || segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return null;
  }
  const path = `${ghPath`/repos/${owner}/${name}/contents`}/${segments.map(encodeURIComponent).join("/")}`;
  try {
    const res = await gh.rest<Record<string, unknown>>("GET", path, { query: { ref: run.head_sha } });
    const file = res.data ?? {};
    if (file.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string") return null;
    return utf8FromBase64(file.content);
  } catch (error) {
    if (isGithubError(error) || error instanceof TypeError || error instanceof DOMException) return null;
    throw error;
  }
}

/** The state a plan shows now: a pending plan past its expiry is `expired`. */
export function stateNow(plan: Plan, now: Date): PlanState {
  return plan.state === "pending" && isExpired(plan, now) ? "expired" : plan.state;
}

export type Display = NonNullable<PlanItemView["display"]>;

/** A run's display text for the preview: read live, shown, never stored (constitution I4). */
export function displayOf(run: Run): Display {
  const out: Display = {};
  const title = run.display_title ?? run.name;
  if (title) out.title = title;
  if (run.html_url) out.url = run.html_url;
  return out;
}

/** Whether this login may apply the plan now, by the last read; the apply checks everything again. */
export function canApply(plan: Plan, now: Date, perms: ReadonlyMap<string, boolean | null>): PlanView["can_apply"] {
  const state = stateNow(plan, now);
  if (state === "expired") return { ok: false, why: "this plan expired; make it again" };
  if (state !== "pending") return { ok: false, why: `this plan is ${state}` };
  const todo = plan.items.filter((i) => i.do);
  if (!todo.length) return { ok: false, why: "nothing to apply: every target is skipped" };
  for (const repo of new Set(todo.map((i) => i.target.repo))) {
    const p = perms.get(repo);
    if (p === false) return { ok: false, why: `you cannot push to ${repo}, so GitHub would refuse this` };
    if (p !== true) return { ok: false, why: `your permission on ${repo} could not be read; try again` };
  }
  return { ok: true, why: "apply it after you confirm; every target is checked against GitHub again first" };
}

/** The response form of a plan: its current state, each item's live display text, and whether it can apply. */
export function viewOf(
  plan: Plan,
  now: Date,
  displays: ReadonlyMap<string, Display>,
  perms: ReadonlyMap<string, boolean | null>,
): PlanView {
  const items: PlanItemView[] = plan.items.map((i) => {
    const d = displays.get(i.key);
    return d ? { ...i, display: d } : { ...i };
  });
  return { ...plan, state: stateNow(plan, now), items, can_apply: canApply(plan, now, perms) };
}

/** The do-items' repositories. */
function doRepos(plan: Plan): string[] {
  return [...new Set(plan.items.filter((i) => i.do).map((i) => i.target.repo))];
}

/** The display text and permissions of a stored plan, read live (GET /plans/{id}); unreadable targets show none. */
export async function liveView(gh: GithubClient, plan: Plan, now: Date): Promise<PlanView> {
  const displays = new Map<string, Display>();
  await mapLimit(plan.items, READ_CONCURRENCY, async (item) => {
    try {
      displays.set(item.key, displayOf(await readRun(gh, item.target.repo, item.target.id)));
    } catch (error) {
      if (!(error instanceof CoreError) && !isGithubError(error)) throw error;
    }
  });
  const perms = stateNow(plan, now) === "pending" ? await pushPermissions(gh, doRepos(plan)) : new Map();
  return viewOf(plan, now, displays, perms);
}

// ---------------------------------------------------------------------------------------------------------
// Making a plan
// ---------------------------------------------------------------------------------------------------------

export interface PlanDeps {
  store: Store;
  audit?: AuditSink | undefined;
  now: () => Date;
  log: Logger;
}

/** POST /api/v1/plans: the plan from the targets' live state, stored, and its preview. */
export async function makePlan(
  d: PlanDeps,
  gh: GithubClient,
  me: Identity,
  via: Via,
  body: PlanCreateRequest,
  policy: Policy,
): Promise<{ view: PlanView; created: boolean }> {
  if (!isRunAction(body.action)) throw new CoreError("bad_request", `${body.action} is not a plan action yet`);
  const action: RunPlanAction = body.action;
  RUN_ACTIONS[action].params.parse(body.params ?? {});
  if (body.texts && Object.keys(body.texts).length) {
    throw new CoreError("bad_request", `${action} takes no text`);
  }
  for (const t of body.targets) {
    if (t.kind !== "run") throw new CoreError("bad_request", `${action} acts on runs, not on a ${t.kind}`);
    const [owner] = splitNwo(t.repo) ?? [];
    if (!sameLogin(owner, body.workspace)) {
      throw new CoreError("bad_request", `${t.repo} is not in the workspace ${body.workspace}`);
    }
  }
  const now = d.now();
  // A login's pending plans are bounded before anything is read from GitHub: a shared core is not a free store.
  const pending = (await d.store.listPlans({ login: me.login, state: "pending", limit: MAX_PENDING_PLANS + 1 })).filter(
    (p) => !isExpired(p, now),
  );
  if (pending.length >= MAX_PENDING_PLANS) {
    const soonest = Math.min(...pending.map((p) => Date.parse(p.expires_at)));
    throw new PlanRefusalError({
      code: "cap_exceeded",
      status: 429,
      message: `you have ${pending.length} plans waiting to be applied: apply them or let them expire before making more`,
      retry_after_s: Math.max(1, Math.ceil((soonest - now.getTime()) / 1000)),
    });
  }
  const runs = await mapLimit(body.targets, READ_CONCURRENCY, async (t) => {
    const { run, at } = await readRunAt(gh, t.repo, t.id);
    // A re-run of a direct dispatch is that dispatch again: the lane check reads what the run's file calls.
    const source =
      action === "run.rerun_failed" && DIRECT_EVENTS.has(run.event) ? await workflowSource(gh, t.repo, run) : undefined;
    return { repo: t.repo, run: source === undefined ? run : { ...run, source }, at };
  });
  // GitHub's 30-day re-run window is judged by GitHub's own clock on the answer, never the host's.
  const items = runs.map(({ repo, run, at }) => runPlanItem(action, repo, run, at));
  const notes = runs
    .map(({ repo, run, at }) => runPlanNote(action, repo, run, at))
    .filter((n): n is string => n !== null);
  const { title, description } = runPlanSummary(action, items);
  const plan = buildPlan({
    action,
    title,
    description,
    workspace: body.workspace,
    createdBy: me.login,
    via,
    now,
    items,
    params: body.params ?? {},
    policy,
    warnings: notes,
  });
  const used = await d.store.countOps(plan.workspace, hourWindowStart(now));
  const capped = checkHourlyCap(used, plan.counts.do, policy);
  if (capped) plan.warnings.push(`${capped.message}; the apply will wait for the window to move`);
  const displays = new Map(runs.map(({ repo, run }) => [runKey(repo, run.id), displayOf(run)] as const));
  const existing = await d.store.getPlan(plan.plan_id);
  // The same plan made again while an apply of it ran or after it: keep that record (no second apply of it).
  if (existing && ["applying", "applied", "partial"].includes(existing.state)) {
    return { view: viewOf(existing, now, displays, new Map()), created: false };
  }
  await d.store.putPlan(plan);
  const perms = await pushPermissions(gh, doRepos(plan));
  d.log.info("plan made", {
    plan_id: plan.plan_id,
    action,
    workspace: plan.workspace,
    do: plan.counts.do,
    skip: plan.counts.skip,
    via,
  });
  return { view: viewOf(plan, now, displays, perms), created: true };
}

// ---------------------------------------------------------------------------------------------------------
// Applying a plan
// ---------------------------------------------------------------------------------------------------------

function auditRow(
  plan: Plan,
  item: PlanItem,
  me: Identity,
  via: Via,
  at: Date,
  outcome: AuditRow["outcome"],
  status: number | null,
  error: ErrorCode | null,
): AuditRow {
  const row: AuditRow = {
    id: crypto.randomUUID(),
    at: isoSeconds(at),
    login: me.login,
    workspace: plan.workspace,
    via,
    action: plan.action,
    plan_id: plan.plan_id,
    repo: item.target.repo,
    target: item.key,
    outcome,
    status,
    error,
  };
  if (item.number) row.number = item.number;
  if (Object.keys(plan.texts_sha256).length) row.texts_sha256 = { ...plan.texts_sha256 };
  return row;
}

async function record(d: PlanDeps, rows: AuditRow[]): Promise<void> {
  if (!rows.length) return;
  await d.store.appendAudit(rows);
  if (d.audit) {
    try {
      await d.audit.write(rows);
    } catch (error) {
      d.log.warn("the audit file could not be written", { error: error instanceof Error ? error.name : "error" });
    }
  }
}

/** Record a pending plan's new state; a plan another apply has since taken keeps its own. */
async function markIfPending(d: PlanDeps, planId: string, state: PlanState): Promise<void> {
  const current = await d.store.getPlan(planId);
  if (current?.state === "pending") await d.store.putPlan({ ...current, state });
}

/** Refused applies that are worth a record: the permission re-check and a plan that moved. */
async function refuse(d: PlanDeps, plan: Plan, me: Identity, via: Via, code: ErrorCode, error: Error): Promise<never> {
  const at = d.now();
  await record(
    d,
    plan.items.filter((i) => i.do).map((i) => auditRow(plan, i, me, via, at, "refused", null, code)),
  );
  throw error;
}

/**
 * POST /api/v1/plans/{id}/apply, after the person confirmed (`confirm: true` is the route's to check). In order:
 * the plan is this login's, pending, not expired and its text unchanged; the acting user can push to every target's
 * repository (live); nothing it was made against moved (live, 409 naming each field); the hourly cap; the
 * workspace's write slot; then each operation once with the acting token, each audited.
 */
export async function applyPlan(
  d: PlanDeps,
  gh: GithubClient,
  me: Identity,
  via: Via,
  planId: string,
  texts: Record<string, string> | undefined,
  policyOf: (workspace: string) => Policy | Promise<Policy>,
): Promise<PlanApplyResult> {
  const plan = await d.store.getPlan(planId);
  // Another login's plan is not found, exactly as a missing one (NFR2): ids are computable from public facts.
  if (!plan || !sameLogin(plan.created_by, me.login)) throw new PlanRefusalError(noPlan(planId));
  const now = d.now();
  const pre = checkApplyPreconditions({ plan, login: me.login, now, texts: texts ?? null });
  if (pre) {
    if (pre.code === "plan_expired") await markIfPending(d, plan.plan_id, "expired");
    throw new PlanRefusalError(pre);
  }
  if (!isRunAction(plan.action)) throw new CoreError("bad_request", `${plan.action} cannot be applied here`);
  const action: RunPlanAction = plan.action;
  const todo = plan.items.filter((i) => i.do);
  if (!todo.length) throw new CoreError("bad_request", "nothing to apply: every target is skipped");
  const policy = await policyOf(plan.workspace);

  // The hourly cap first, refused attempts counted: a caller who cannot write spends no GitHub read and no audit row
  // once the workspace's hour is full (checked again under the write slot).
  const spent = checkHourlyCap(await d.store.countOps(plan.workspace, hourWindowStart(now)), todo.length, policy);
  if (spent) throw new PlanRefusalError(spent);

  // The acting user's own permission, read live: GitHub decides (constitution I1).
  const perms = await pushPermissions(gh, doRepos(plan), { fresh: true, strict: true });
  const denied = [...perms].filter(([, ok]) => ok !== true).map(([repo]) => repo);
  if (denied.length) {
    const err = new CoreError("no_permission", `you cannot push to ${denied.join(", ")}, so this plan is not applied`);
    return refuse(d, plan, me, via, "no_permission", err);
  }

  // Every target read again: anything that moved refuses the whole plan (409).
  const live: Record<string, Record<string, ObservedValue> | null> = {};
  await mapLimit(plan.items, READ_CONCURRENCY, async (item) => {
    try {
      live[item.key] = RUN_ACTIONS[action].observe(await readRun(gh, item.target.repo, item.target.id, true));
    } catch (error) {
      if (error instanceof CoreError && error.code === "not_found") live[item.key] = null;
      else throw error;
    }
  });
  const moved = compareObserved(plan.items, live);
  if (moved.length) {
    await markIfPending(d, plan.plan_id, "stale");
    return refuse(d, plan, me, via, "plan_moved", new PlanRefusalError(movedRefusal(moved)));
  }

  // One write slot per workspace. The holder is this attempt, not the plan, so two applies of one plan cannot both
  // hold it; under the slot, the plan must still be pending and the hourly cap must still allow it.
  const holder = `${plan.plan_id}/${crypto.randomUUID()}`;
  if (!(await d.store.acquireWriteSlot(plan.workspace, holder, now.getTime(), WRITE_SLOT_TTL_MS))) {
    throw new CoreError(
      "write_slot_busy",
      `another plan is being applied in ${plan.workspace}; try again when it finishes`,
    );
  }
  let claimed = false;
  try {
    const current = await d.store.getPlan(plan.plan_id);
    if (current?.state !== "pending") {
      throw new CoreError("plan_not_pending", `this plan is ${current?.state ?? "gone"}, not pending`);
    }
    const used = await d.store.countOps(plan.workspace, hourWindowStart(now));
    const capped = checkHourlyCap(used, todo.length, policy);
    if (capped) throw new PlanRefusalError(capped);
    await d.store.putPlan({ ...plan, state: "applying" });
    claimed = true;
  } finally {
    if (!claimed) await d.store.releaseWriteSlot(plan.workspace, holder);
  }

  const results: PlanApplyItemResult[] = [];
  const rows: AuditRow[] = [];
  let state: PlanState = "failed";
  let appliedAt = now;
  const descriptor = RUN_ACTIONS[action];
  try {
    let stop: CoreError | null = null;
    for (const item of todo) {
      let row: AuditRow;
      if (stop) {
        row = auditRow(plan, item, me, via, d.now(), "failed", null, stop.code);
        results.push({ key: item.key, ok: false, error: stop.code, audit_id: row.id });
      } else {
        // The request comes from the action's own descriptor, never from the stored record.
        const req = descriptor.request(item.target.repo, item.target.id);
        try {
          const res = await gh.rest(req.method, req.path, { okStatuses: descriptor.okStatuses, etag: false });
          row = auditRow(plan, item, me, via, d.now(), "ok", res.status, null);
          results.push({ key: item.key, ok: true, status: res.status, audit_id: row.id });
        } catch (error) {
          if (!isGithubError(error)) throw error;
          const refusal = githubRefusal(error);
          // GitHub refusing this one operation (a 403 or 422 for this run: too old to re-run, nothing to re-run, a
          // disabled workflow) is its own outcome, and the rest are still tried. The push permission was re-checked
          // live before any write, so a 403 here is not "you cannot write to this repository".
          const own = isTargetRefusal(error);
          const code: ErrorCode = own ? "github_refused" : refusal.code;
          row = auditRow(plan, item, me, via, d.now(), own ? "refused" : "failed", error.status || null, code);
          const result: PlanApplyItemResult = { key: item.key, ok: false, error: code, audit_id: row.id };
          if (error.status) result.status = error.status;
          results.push(result);
          // A refused token, a spent rate limit, SSO or no network stops the rest: they would fail the same way.
          if (!own && isGlobalFailure(error)) stop = refusal;
        }
      }
      rows.push(row);
    }
    const ok = results.filter((r) => r.ok).length;
    state = ok === todo.length ? "applied" : ok > 0 ? "partial" : "failed";
  } finally {
    appliedAt = d.now();
    await d.store.putPlan({ ...plan, state, applied_at: isoSeconds(appliedAt), applied_by: me.login });
    await record(d, rows);
    await d.store.releaseWriteSlot(plan.workspace, holder);
  }
  const ok = results.filter((r) => r.ok).length;
  d.log.info("plan applied", {
    plan_id: plan.plan_id,
    action,
    workspace: plan.workspace,
    state,
    ok,
    failed: results.length - ok,
    via,
  });
  return {
    plan_id: plan.plan_id,
    state,
    applied_at: isoSeconds(appliedAt),
    applied_by: me.login,
    via,
    results,
    counts: { ok, failed: results.length - ok, skipped: plan.items.length - todo.length },
  };
}
