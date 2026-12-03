/**
 * The plan protocol (constitution I2, FR26): every GitHub write is a plan whose id covers its action, its
 * parameters, each target's observed state, its creator's login and its workspace, that expires 15 minutes after
 * it was made, holds at most 50 operations, counts toward 200 operations an hour per workspace, keeps free text
 * only as its SHA-256 digest, and is applied only when nothing it was made against has moved. The core stores and
 * applies plans; the rules are here, so every surface applies the same ones (I8).
 *
 * Ported from hub tools/fleetcore/prqueue.py `plan_id` :1001 (extended with the observed state, the creator and the
 * workspace), the caps of tools/console/gh_projects_write.py :32-33 and the apply re-plan of
 * tools/console/pr_queue.py `apply` :947-1027 (refuse what moved, naming it).
 */
import { sha256Hex } from "./hash";
import { CAPS, DEFAULT_POLICY, type Policy } from "./policy";
import {
  type ErrorCode,
  type Moved,
  type ObservedValue,
  type Plan,
  type PlanAction,
  type PlanItem,
  SCHEMA_IDS,
  type Via,
} from "./schemas";

/** How many hex characters of the digest a plan id keeps (the hub's length). */
export const PLAN_ID_LENGTH = 16;
/** The window the hourly cap counts over. */
export const HOUR_MS = 3_600_000;

/** The HTTP status of each refusal the plan protocol and the core's guards answer with (packages/CONTRACTS.md). */
export const REFUSAL_STATUS = {
  bad_request: 400,
  confirm_required: 400,
  unauthorized: 401,
  forbidden: 403,
  no_permission: 403,
  plan_not_yours: 403,
  lane_refused: 403,
  not_found: 404,
  plan_moved: 409,
  plan_not_pending: 409,
  write_slot_busy: 409,
  text_mismatch: 409,
  conflict: 409,
  github_refused: 422,
  plan_expired: 410,
  gone: 410,
  misdirected: 421,
  cap_exceeded: 429,
  rate_limited: 429,
  internal: 500,
  github_error: 502,
  sso_required: 403,
  unavailable: 503,
} as const satisfies Record<ErrorCode, number>;

/** Why a plan is refused: an error code, its status, the core's own message, and what moved or when to retry. */
export interface PlanRefusal {
  code: ErrorCode;
  status: number;
  message: string;
  moved?: Moved[];
  retry_after_s?: number;
}

/** A refusal raised while a plan is built (a cap, a duplicate target). */
export class PlanRefusalError extends Error {
  readonly refusal: PlanRefusal;
  constructor(refusal: PlanRefusal) {
    super(refusal.message);
    this.name = "PlanRefusalError";
    this.refusal = refusal;
  }
}

export function refusal(code: ErrorCode, message: string, extra: Partial<PlanRefusal> = {}): PlanRefusal {
  return { code, status: REFUSAL_STATUS[code], message, ...extra };
}

// ---------------------------------------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------------------------------------

/** JSON with every object's keys sorted, so equal values always serialise to the same text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    return text === undefined ? "null" : text;
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** A login or workspace as an identity: GitHub compares them without regard to case. */
export function sameLogin(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase();
}

/** What a plan id covers. */
export interface PlanIdInput {
  action: PlanAction;
  params: Record<string, unknown>;
  items: readonly Pick<PlanItem, "key" | "do" | "observed">[];
  createdBy: string;
  workspace: string;
  /** The free text's digests: a different comment is a different plan. */
  textsSha256?: Record<string, string>;
}

/**
 * A plan's identity: the action, its parameters, every target's key, whether it is done or skipped and the state it
 * was observed in, the creator and the workspace (both compared without case), and the free text's digests. Any
 * change there is a new plan, so a stale preview cannot be applied.
 */
export function planId(input: PlanIdInput): string {
  const blob = canonicalJson({
    schema: SCHEMA_IDS.plan,
    action: input.action,
    params: input.params,
    items: input.items.map((i) => ({ key: i.key, do: i.do, observed: normalisedObserved(i.observed) })),
    created_by: input.createdBy.toLowerCase(),
    workspace: input.workspace.toLowerCase(),
    texts_sha256: input.textsSha256 ?? {},
  });
  return sha256Hex(blob).slice(0, PLAN_ID_LENGTH);
}

function normalisedObserved(observed: Readonly<Record<string, ObservedValue>>): Record<string, ObservedValue> {
  const out: Record<string, ObservedValue> = {};
  for (const [k, v] of Object.entries(observed)) out[k] = Array.isArray(v) ? [...v].sort() : v;
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Free text: held only as its digest (constitution I4)
// ---------------------------------------------------------------------------------------------------------

/** The SHA-256 of each free text, by its key. */
export function textsSha256(texts: Readonly<Record<string, string>> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(texts ?? {})) out[k] = sha256Hex(v);
  return out;
}

/** The keys whose resent text is missing, extra or differs from the digest the plan holds. */
export function textMismatches(
  planned: Readonly<Record<string, string>>,
  given: Readonly<Record<string, string>> | null | undefined,
): string[] {
  const sent = given ?? {};
  const keys = new Set([...Object.keys(planned), ...Object.keys(sent)]);
  return [...keys]
    .filter((k) => {
      const text = Object.hasOwn(sent, k) ? sent[k] : undefined;
      const digest = Object.hasOwn(planned, k) ? planned[k] : undefined;
      return text === undefined || digest === undefined || sha256Hex(text) !== digest;
    })
    .sort();
}

// ---------------------------------------------------------------------------------------------------------
// Time and caps
// ---------------------------------------------------------------------------------------------------------

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** When a plan made at `createdAt` stops being appliable (`policy.caps.plan_ttl_s`, at most 15 minutes). */
export function expiresAt(createdAt: Date, policy: Policy = DEFAULT_POLICY): string {
  const ttl = Math.min(policy.caps.plan_ttl_s, CAPS.planTtlS);
  return iso(createdAt.getTime() + ttl * 1000);
}

/** Whether a plan has expired at `now` (an unreadable expiry counts as expired). */
export function isExpired(plan: Pick<Plan, "expires_at">, now: Date): boolean {
  const at = Date.parse(plan.expires_at);
  return !Number.isFinite(at) || now.getTime() >= at;
}

/** The start of the hourly cap's window at `now`, for the store's `countOps(workspace, since)`. */
export function hourWindowStart(now: Date): string {
  return iso(now.getTime() - HOUR_MS);
}

/** The operations of a plan that write (items with `do`). */
export function opsOf(items: readonly Pick<PlanItem, "do">[]): number {
  return items.filter((i) => i.do).length;
}

/** A plan larger than `policy.caps.plan_ops` (at most 50) operations is refused. */
export function checkPlanCap(
  items: readonly Pick<PlanItem, "do">[],
  policy: Policy = DEFAULT_POLICY,
): PlanRefusal | null {
  const cap = Math.min(policy.caps.plan_ops, CAPS.planOps);
  const ops = opsOf(items);
  if (items.length > CAPS.planOps || ops > cap) {
    return refusal(
      "cap_exceeded",
      `a plan holds at most ${cap} operations; this one has ${ops} of ${items.length} targets`,
    );
  }
  return null;
}

/**
 * The hourly cap: `used` operations applied or refused in the workspace in the last hour plus `adding` must stay
 * within `policy.caps.hourly_ops` (at most 200). Refused attempts count, so a caller who cannot write cannot fill the
 * audit without end either. `retryAfterS` is when the oldest counted operation leaves the window, when the store
 * knows it; an hour otherwise.
 */
export function checkHourlyCap(
  used: number,
  adding: number,
  policy: Policy = DEFAULT_POLICY,
  retryAfterS = 3600,
): PlanRefusal | null {
  const cap = Math.min(policy.caps.hourly_ops, CAPS.hourlyOps);
  if (used + adding > cap) {
    return refusal(
      "cap_exceeded",
      `a workspace applies at most ${cap} operations an hour, refused ones included: ${used} in the last hour, and this plan has ${adding}`,
      { retry_after_s: Math.max(1, Math.ceil(retryAfterS)) },
    );
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Building a plan
// ---------------------------------------------------------------------------------------------------------

export interface BuildPlanInput {
  action: PlanAction;
  title: string;
  description: string;
  workspace: string;
  createdBy: string;
  via: Via;
  now: Date;
  items: readonly PlanItem[];
  params?: Record<string, unknown>;
  /** Free text the apply must resend; only its digests are kept. */
  texts?: Readonly<Record<string, string>> | null;
  policy?: Policy;
  warnings?: readonly string[];
  proposedBy?: string;
}

/**
 * The stored plan (no GitHub text: `title` and `description` are the core's own, from ids and states). Throws a
 * `PlanRefusalError` for a plan over the cap, an empty plan or one that names a target twice.
 */
export function buildPlan(input: BuildPlanInput): Plan {
  const policy = input.policy ?? DEFAULT_POLICY;
  if (!input.items.length) throw new PlanRefusalError(refusal("bad_request", "a plan needs at least one target"));
  const keys = new Set<string>();
  for (const item of input.items) {
    if (keys.has(item.key)) throw new PlanRefusalError(refusal("bad_request", `${item.key} appears twice in the plan`));
    keys.add(item.key);
  }
  const capped = checkPlanCap(input.items, policy);
  if (capped) throw new PlanRefusalError(capped);
  const params = input.params ?? {};
  const digests = textsSha256(input.texts);
  const items = input.items.map((i) => ({ ...i, observed: { ...i.observed } }));
  const plan: Plan = {
    schema: SCHEMA_IDS.plan,
    plan_id: planId({
      action: input.action,
      params,
      items,
      createdBy: input.createdBy,
      workspace: input.workspace,
      textsSha256: digests,
    }),
    action: input.action,
    title: input.title,
    description: input.description,
    workspace: input.workspace,
    created_by: input.createdBy,
    created_at: iso(input.now.getTime()),
    expires_at: expiresAt(input.now, policy),
    via: input.via,
    state: "pending",
    items,
    counts: { do: opsOf(items), skip: items.length - opsOf(items) },
    params,
    texts_sha256: digests,
    warnings: [...(input.warnings ?? [])],
  };
  if (input.proposedBy) plan.proposed_by = input.proposedBy;
  return plan;
}

// ---------------------------------------------------------------------------------------------------------
// Applying a plan
// ---------------------------------------------------------------------------------------------------------

export interface ApplyPreconditions {
  plan: Plan;
  /** The login applying it, as GitHub answered for the acting token. */
  login: string;
  /** The workspace the request names, when it names one. */
  workspace?: string | null;
  now: Date;
  /** The free text resent with the apply. */
  texts?: Readonly<Record<string, string>> | null;
}

/** The answer for a plan id this login has no plan under: the same whether the plan is missing or another's. */
export function noPlan(planId: string): PlanRefusal {
  return refusal("not_found", `no plan ${planId}: make the plan first`);
}

/**
 * The checks an apply passes before anything is read from GitHub, in order: the plan is the caller's (login and
 * workspace), still pending, not expired, and its free text is resent unchanged. Null when it may proceed to the
 * live re-read (`compareObserved`), the hourly cap and the write slot.
 *
 * Another login's (or workspace's) plan is not found (404), exactly as a missing one, as GET answers it: plan ids
 * are computable from public facts, so a different answer would tell anyone whether that login planned on those runs.
 */
export function checkApplyPreconditions(input: ApplyPreconditions): PlanRefusal | null {
  const { plan } = input;
  if (!sameLogin(plan.created_by, input.login)) return noPlan(plan.plan_id);
  if (input.workspace && !sameLogin(plan.workspace, input.workspace)) return noPlan(plan.plan_id);
  if (plan.state !== "pending") return refusal("plan_not_pending", `this plan is ${plan.state}, not pending`);
  if (isExpired(plan, input.now)) return refusal("plan_expired", "this plan expired; make it again");
  const mismatched = textMismatches(plan.texts_sha256, input.texts);
  if (mismatched.length) {
    return refusal("text_mismatch", `the text sent with the apply differs from the plan: ${mismatched.join(", ")}`);
  }
  return null;
}

function sameValue(a: ObservedValue | undefined, b: ObservedValue | undefined): boolean {
  const x = a === undefined ? null : a;
  const y = b === undefined ? null : b;
  if (Array.isArray(x) || Array.isArray(y)) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
    const xs = [...x].sort();
    const ys = [...y].sort();
    return xs.every((v, i) => v === ys[i]);
  }
  return x === y;
}

/** The live state of each target, by item key; null or a missing key means the target could not be read. */
export type LiveObserved = Readonly<Record<string, Readonly<Record<string, ObservedValue>> | null | undefined>>;

/**
 * What moved between the plan and the live re-read: one entry per field whose value differs, and one `exists` entry
 * for a target that could not be read again. Every item counts, skipped ones too: a plan is applied only as shown.
 */
export function compareObserved(items: readonly PlanItem[], live: LiveObserved): Moved[] {
  const moved: Moved[] = [];
  for (const item of items) {
    const now = Object.hasOwn(live, item.key) ? live[item.key] : undefined;
    if (now === null || now === undefined) {
      moved.push({ key: item.key, field: "exists", planned: true, observed: false });
      continue;
    }
    for (const [field, planned] of Object.entries(item.observed)) {
      const observed = Object.hasOwn(now, field) ? now[field] : undefined;
      if (!sameValue(planned, observed)) moved.push({ key: item.key, field, planned, observed: observed ?? null });
    }
  }
  return moved;
}

/** The 409 for a plan whose targets moved, naming each field. */
export function movedRefusal(moved: readonly Moved[]): PlanRefusal {
  const fields = [...new Set(moved.map((m) => `${m.key} ${m.field}`))].slice(0, 5).join("; ");
  return refusal("plan_moved", `what this plan was made against has changed (${fields}); make the plan again`, {
    moved: [...moved],
  });
}
