/**
 * The plan protocol's routes (constitution I2, FR26, FR28): `POST /plans` makes a plan and answers its preview,
 * `GET /plans` and `GET /plans/{id}` read this login's plans, `POST /plans/{id}/apply` applies one after a person's
 * confirm, and `GET /audit` lists this login's audit rows. A login sees only its own plans and rows (NFR2); the work
 * is in ../plan-ops.ts.
 *
 * Ported from hub tools/console/pr_queue.py `plan` :794 and `apply` :947-1027 and tools/console/gh_projects_write.py
 * `plan` :133 and `apply` :168 (the confirm is required, never assumed).
 */
import {
  AuditListSchema,
  LOGIN_PATTERN,
  PlanApplyRequestSchema,
  PlanApplyResultSchema,
  PlanCreateRequestSchema,
  PlanListSchema,
  PlanStateSchema,
  PlanViewSchema,
  sameLogin,
} from "@bamr87/githubai-engine";
import { createRoute } from "@hono/zod-openapi";
import { type ZodError, z } from "zod";
import { CoreError, zodSummary } from "../errors";
import { type CoreContext, errors, json, router } from "../http";
import { requireIdentity } from "../middleware/identity";
import { applyPlan, liveView, makePlan, type PlanDeps, stateNow } from "../plan-ops";
import { MAX_LIST_LIMIT } from "../store/memory";

const PlanIdParamsSchema = z.object({
  id: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .describe("The plan id"),
});

const limitQuery = z
  .string()
  .regex(/^[1-9][0-9]{0,3}$/)
  .optional()
  .describe("At most this many (default 100, at most 1000)");

const PlansQuerySchema = z.object({
  workspace: z.string().regex(LOGIN_PATTERN).optional().describe("Only this workspace's plans"),
  state: PlanStateSchema.optional().describe("Only plans in this state"),
  limit: limitQuery,
});

const AuditQuerySchema = z.object({
  workspace: z.string().regex(LOGIN_PATTERN).optional().describe("Only this workspace's rows"),
  before: z.iso.datetime({ offset: true }).optional().describe("Only rows before this time (paging)"),
  limit: limitQuery,
});

const tags = ["plans"];

const createPlanRoute = createRoute({
  method: "post",
  path: "/plans",
  summary: "Make a plan from its targets' live state and answer the preview a person confirms",
  tags,
  request: {
    body: { required: true, content: { "application/json": { schema: PlanCreateRequestSchema } } },
  },
  responses: {
    200: json(PlanViewSchema, "The same plan made again while it is being or has been applied: its record"),
    201: json(PlanViewSchema, "The plan's preview"),
    ...errors(400, 401, 403, 404, 421, 429, 502),
  },
});

const listPlansRoute = createRoute({
  method: "get",
  path: "/plans",
  summary: "This login's plans, newest first",
  tags,
  request: { query: PlansQuerySchema },
  responses: { 200: json(PlanListSchema, "The plans"), ...errors(400, 401, 421) },
});

const getPlanRoute = createRoute({
  method: "get",
  path: "/plans/{id}",
  summary: "One of this login's plans, with its display text read live",
  tags,
  request: { params: PlanIdParamsSchema },
  responses: { 200: json(PlanViewSchema, "The plan"), ...errors(400, 401, 404, 421, 502) },
});

const applyPlanRoute = createRoute({
  method: "post",
  path: "/plans/{id}/apply",
  summary: "Apply a plan after a person confirmed it: re-checked live, refused with 409 if anything moved",
  tags,
  request: {
    params: PlanIdParamsSchema,
    body: { required: true, content: { "application/json": { schema: PlanApplyRequestSchema } } },
  },
  responses: {
    200: json(PlanApplyResultSchema, "The apply ran; each operation's result"),
    ...errors(400, 401, 403, 404, 409, 410, 421, 429, 502),
  },
});

const auditRoute = createRoute({
  method: "get",
  path: "/audit",
  summary: "This login's audit rows, newest first",
  tags,
  request: { query: AuditQuerySchema },
  responses: { 200: json(AuditListSchema, "The audit rows"), ...errors(400, 401, 421) },
});

/** A missing or false `confirm` is `confirm_required`: only a person's confirm sets it. Thrown, so `onError` answers. */
const confirmHook = (result: { success: true } | { success: false; error: unknown }): undefined => {
  if (result.success) return undefined;
  const issues = (result.error as { issues?: { path?: PropertyKey[] }[] }).issues ?? [];
  if (issues.some((i) => i.path?.[0] === "confirm")) {
    throw new CoreError(
      "confirm_required",
      "a plan is applied only after a person confirms it: send { confirm: true } from the confirm dialog",
    );
  }
  throw new CoreError("bad_request", zodSummary(result.error as ZodError));
};

const limitOf = (v: string | undefined): number => Math.min(MAX_LIST_LIMIT, v ? Number(v) : 100);

export function planRoutes(ctx: CoreContext) {
  const { deps } = ctx;
  const planDeps = (log: PlanDeps["log"]): PlanDeps => ({ store: deps.store, audit: deps.audit, now: deps.now, log });
  return router()
    .openapi(createPlanRoute, async (c) => {
      const me = await requireIdentity(c);
      const body = c.req.valid("json");
      if (!LOGIN_PATTERN.test(body.workspace)) throw new CoreError("bad_request", "workspace: expected a login");
      const policy = await deps.policy(body.workspace);
      const { view, created } = await makePlan(planDeps(c.var.log), c.var.acting.github, me, c.var.via, body, policy);
      return created ? c.json(view, 201) : c.json(view, 200);
    })
    .openapi(listPlansRoute, async (c) => {
      const me = await requireIdentity(c);
      const { workspace, state, limit } = c.req.valid("query");
      const n = limitOf(limit);
      const now = deps.now();
      const stored = await deps.store.listPlans({
        login: me.login,
        ...(workspace ? { workspace } : {}),
        limit: MAX_LIST_LIMIT,
      });
      const shown = stored.map((p) => ({ ...p, state: stateNow(p, now) })).filter((p) => !state || p.state === state);
      return c.json({ items: shown.slice(0, n), truncated: shown.length > n }, 200);
    })
    .openapi(getPlanRoute, async (c) => {
      const me = await requireIdentity(c);
      const { id } = c.req.valid("param");
      const plan = await deps.store.getPlan(id);
      // Another login's plan is not found here (NFR2): its existence is not this login's to know.
      if (!plan || !sameLogin(plan.created_by, me.login)) throw new CoreError("not_found", `no plan ${id}`);
      return c.json(await liveView(c.var.acting.github, plan, deps.now()), 200);
    })
    .openapi(
      applyPlanRoute,
      async (c) => {
        const me = await requireIdentity(c);
        const { id } = c.req.valid("param");
        const body = c.req.valid("json");
        const result = await applyPlan(
          planDeps(c.var.log),
          c.var.acting.github,
          me,
          c.var.via,
          id,
          body.texts,
          deps.policy,
        );
        return c.json(result, 200);
      },
      confirmHook,
    )
    .openapi(auditRoute, async (c) => {
      const me = await requireIdentity(c);
      const { workspace, before, limit } = c.req.valid("query");
      const n = limitOf(limit);
      const rows = await deps.store.listAudit({
        login: me.login,
        ...(workspace ? { workspace } : {}),
        ...(before ? { before } : {}),
        limit: Math.min(MAX_LIST_LIMIT, n + 1),
      });
      return c.json({ items: rows.slice(0, n), truncated: rows.length > n }, 200);
    });
}
