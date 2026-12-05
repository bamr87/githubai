/**
 * `GET /api/v1/prs?workspace=` (FR18): every open pull request of a workspace in one view, with superseded checks
 * collapsed, readiness, the gate verdict under the workspace's policy, who moves next and the groups. `group=`
 * narrows the rows to one group (the counts and groups stay whole); `refresh=force` reads the search and every
 * detail again. A workspace GitHub does not know, or hides from the token, is 404, as /repos answers it.
 *
 * Ported from hub tools/console/pr_queue.py `queue` (its read half; `filtered` for the group), with the reader in
 * ../queue.ts.
 */
import { LOGIN_PATTERN, PR_GROUPS, PrQueueSchema, sameLogin } from "@bamr87/githubai-engine";
import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import { API_ERRORS, type CoreContext, errors, json, router } from "../http";
import { requireIdentity } from "../middleware/identity";
import { type QueueCaches, readQueue } from "../queue";

const PrsQuerySchema = z.object({
  workspace: z.string().regex(LOGIN_PATTERN).describe("The workspace: the user's login or an organization"),
  group: z.enum(PR_GROUPS).optional().describe("Only the rows of this group"),
  refresh: z
    .enum(["auto", "force"])
    .optional()
    .describe("`force` reads the search and every pull request's detail again"),
});

const prsRoute = createRoute({
  method: "get",
  path: "/prs",
  summary: "The PR queue of a workspace (githubai.prs/v1)",
  tags: ["prs"],
  request: { query: PrsQuerySchema },
  responses: { 200: json(PrQueueSchema, "The PR queue"), ...errors(...API_ERRORS) },
});

/** A monotonic clock in milliseconds where the host has one (the budget must not jump with the wall clock). */
const monotonic = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function prRoutes(ctx: CoreContext, caches: QueueCaches) {
  return router().openapi(prsRoute, async (c) => {
    const me = await requireIdentity(c);
    const { workspace, group, refresh } = c.req.valid("query");
    const policy = await ctx.deps.policy(workspace);
    const acting = c.var.acting;
    const own = sameLogin(workspace, me.login);
    const doc = await readQueue({
      github: acting.github,
      workspace,
      kind: own ? "user" : "org",
      policy,
      now: ctx.deps.now(),
      clock: monotonic,
      cache: caches.detail,
      searches: caches.search,
      digest: acting.digest,
      force: refresh === "force",
      checkOwner: !own,
      redact: acting.redact,
    });
    if (doc.status !== "ok") {
      c.var.log.warn("the PR queue is incomplete", {
        workspace,
        status: doc.status,
        kinds: doc.errors.map((e) => e.kind),
      });
    }
    if (group) doc.rows = doc.rows.filter((r) => r.group === group);
    return c.json(doc, 200);
  });
}
