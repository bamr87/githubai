/**
 * Plans and the audit log: every write (constitution I2, FR26, FR28, NFR10).
 * Part of the wire contract re-exported by ../schemas.ts; its conventions apply here.
 */
import { z } from "zod";
import {
  ErrorCodeSchema,
  IsoTimeSchema,
  listOf,
  NwoSchema,
  ObservedValueSchema,
  SCHEMA_IDS,
  Sha256Schema,
  ViaSchema,
} from "./common";

const count = z.number().int().nonnegative();

// ---------------------------------------------------------------------------------------------------------
// Plans: every write (constitution I2, FR26)
// ---------------------------------------------------------------------------------------------------------

/** The plan actions. P0 has the run controls; later phases add (PRD § 6). Merge and close are never here. */
export const PLAN_ACTIONS = ["run.rerun_failed", "run.cancel"] as const;
export const PlanActionSchema = z.enum(PLAN_ACTIONS).meta({ id: "PlanAction" });

export const PlanStateSchema = z
  .enum(["pending", "applying", "applied", "partial", "failed", "stale", "expired"])
  .meta({ id: "PlanState" });

/** What a plan operation acts on. `id` is the run, issue, pull request or workflow number. */
export const PlanTargetSchema = z
  .object({
    repo: NwoSchema,
    kind: z.enum(["run", "issue", "pull", "workflow"]),
    id: z.number().int().positive(),
  })
  .meta({ id: "PlanTarget" });

/** One operation as stored: no GitHub text (constitution I4). */
export const PlanItemSchema = z
  .object({
    /** Stable per target, e.g. `acme/web/runs/123` or `acme/web#12`. */
    key: z.string(),
    target: PlanTargetSchema,
    do: z.boolean(),
    /** Why the operation is skipped, when `do` is false. */
    skip: z.string().optional(),
    /** The state the plan was made against (run status, head SHA, labels, ...): the plan id covers it. */
    observed: z.record(z.string(), ObservedValueSchema),
    /** The server's own description of the effect, from ids and states only. */
    description: z.string(),
    /** The REST call the apply makes (method and path; a body's text is held only as its sha256). */
    request: z.object({ method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]), path: z.string() }).optional(),
    /** The number a person knows the target by (a run's `#411`); `target.id` is its id, shown second. */
    number: z.number().int().positive().optional(),
  })
  .meta({ id: "PlanItem" });

/** A stored plan. Bound to its creator's login and workspace; expires 15 minutes after creation. */
export const PlanSchema = z
  .object({
    schema: z.literal(SCHEMA_IDS.plan),
    plan_id: z.string(),
    action: PlanActionSchema,
    title: z.string(),
    description: z.string(),
    workspace: z.string(),
    created_by: z.string(),
    created_at: IsoTimeSchema,
    expires_at: IsoTimeSchema,
    via: ViaSchema,
    state: PlanStateSchema,
    items: z.array(PlanItemSchema),
    counts: z.object({ do: count, skip: count }),
    params: z.record(z.string(), z.unknown()),
    /** Free text the apply must resend (a comment body, say), held only as its digest. */
    texts_sha256: z.record(z.string(), Sha256Schema),
    warnings: z.array(z.string()),
    proposed_by: z.string().optional(),
    applied_at: IsoTimeSchema.nullable().optional(),
    applied_by: z.string().nullable().optional(),
  })
  .meta({ id: "Plan" });

/** A plan operation as a response shows it: the stored item plus display text read live (never stored). */
export const PlanItemViewSchema = PlanItemSchema.extend({
  display: z.object({ title: z.string().optional(), url: z.string().optional() }).optional(),
}).meta({ id: "PlanItemView" });

/** `POST /api/v1/plans` and `GET /api/v1/plans/{id}`: the preview a person confirms. */
export const PlanViewSchema = PlanSchema.extend({
  items: z.array(PlanItemViewSchema),
  /** Whether this login may apply it now (push permission, state, expiry), by the last read; apply re-checks live. */
  can_apply: z.object({ ok: z.boolean(), why: z.string() }),
}).meta({ id: "PlanView" });

/** `POST /api/v1/plans`. Its `via` is derived from how the request authenticated, never from the body or a header. */
export const PlanCreateRequestSchema = z
  .object({
    action: PlanActionSchema,
    workspace: z.string().min(1),
    targets: z.array(PlanTargetSchema).min(1).max(50),
    params: z.record(z.string(), z.unknown()).optional(),
    texts: z.record(z.string(), z.string()).optional(),
  })
  .meta({ id: "PlanCreateRequest" });

/**
 * `POST /api/v1/plans/{id}/apply`. `confirm` must be true. The API applies for any holder of a credential that could
 * make the same write anyway; the surfaces githubai ships set it only after a person confirms (the web dialog, the
 * VS Code modal, which strips any `confirm` the webview sends), and no MCP tool applies.
 */
export const PlanApplyRequestSchema = z
  .object({
    confirm: z.literal(true),
    texts: z.record(z.string(), z.string()).optional(),
  })
  .meta({ id: "PlanApplyRequest" });

export const PlanApplyItemResultSchema = z
  .object({
    key: z.string(),
    ok: z.boolean(),
    /** GitHub's HTTP status for the write. */
    status: z.number().int().optional(),
    error: ErrorCodeSchema.optional(),
    audit_id: z.string().optional(),
  })
  .meta({ id: "PlanApplyItemResult" });

/** The answer to an apply that ran. A refused apply (409, 403, 410) answers with `ErrorBodySchema` instead. */
export const PlanApplyResultSchema = z
  .object({
    plan_id: z.string(),
    state: PlanStateSchema,
    applied_at: IsoTimeSchema,
    applied_by: z.string(),
    via: ViaSchema,
    results: z.array(PlanApplyItemResultSchema),
    counts: z.object({ ok: count, failed: count, skipped: count }),
  })
  .meta({ id: "PlanApplyResult" });

export const PlanListSchema = listOf(PlanSchema).meta({ id: "PlanList" });

// ---------------------------------------------------------------------------------------------------------
// Audit (FR28, NFR10)
// ---------------------------------------------------------------------------------------------------------

/** One applied (or refused) operation: who, where, how, what, and the outcome; digests, never GitHub text. */
export const AuditRowSchema = z
  .object({
    id: z.string(),
    at: IsoTimeSchema,
    login: z.string(),
    workspace: z.string(),
    via: ViaSchema,
    action: PlanActionSchema,
    plan_id: z.string(),
    repo: NwoSchema,
    /** The target's key (`owner/name/runs/<id>`): its id. */
    target: z.string(),
    /** The number a person knows the target by (a run's `#411`), when it has one. */
    number: z.number().int().positive().optional(),
    outcome: z.enum(["ok", "failed", "refused"]),
    status: z.number().int().nullable(),
    error: ErrorCodeSchema.nullable(),
    texts_sha256: z.record(z.string(), Sha256Schema).optional(),
  })
  .meta({ id: "AuditRow" });
export const AuditListSchema = listOf(AuditRowSchema).meta({ id: "AuditList" });

// ---------------------------------------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------------------------------------

export type PlanAction = z.infer<typeof PlanActionSchema>;
export type PlanState = z.infer<typeof PlanStateSchema>;
export type PlanTarget = z.infer<typeof PlanTargetSchema>;
export type PlanItem = z.infer<typeof PlanItemSchema>;
export type Plan = z.infer<typeof PlanSchema>;
export type PlanItemView = z.infer<typeof PlanItemViewSchema>;
export type PlanView = z.infer<typeof PlanViewSchema>;
export type PlanCreateRequest = z.infer<typeof PlanCreateRequestSchema>;
export type PlanApplyRequest = z.infer<typeof PlanApplyRequestSchema>;
export type PlanApplyItemResult = z.infer<typeof PlanApplyItemResultSchema>;
export type PlanApplyResult = z.infer<typeof PlanApplyResultSchema>;
export type PlanList = z.infer<typeof PlanListSchema>;
export type AuditRow = z.infer<typeof AuditRowSchema>;
export type AuditList = z.infer<typeof AuditListSchema>;
