/**
 * `createApp(deps)`: the one Hono app every host runs (constitution I8). The CLI serves it with @hono/node-server
 * (and may add its static web assets to the returned app), the VS Code extension host calls `app.fetch` with no
 * port, and from P1 a browser tab runs it in-process.
 *
 * In order, every request passes: the secure headers and CSP (set on whatever answers, refusals included), the Host
 * allowlist (421), the Origin check on writes (403), and under /api the launch token or access key (401) and a body
 * limit; under /api/v1 the acting token is resolved (middleware/identity.ts). The routes are chained, so `AppType`
 * carries every route's types for `hc<AppType>` in the web client, and the OpenAPI 3.1 document is served at
 * /api/v1/openapi.json (its snapshot, packages/core/openapi.snapshot.json, makes every API change visible in review:
 * constitution I11).
 *
 * Error mapping ported from hub tools/console/app.py `_gh_errors` :1249-1259 (errors.ts).
 */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { errorBody, refusalOf } from "./errors";
import { type AppEnv, type CoreContext, router } from "./http";
import { API_PREFIX, hostGuard, keyGuard, originGuard, secureHeaders } from "./middleware/guards";
import { identityCache, identityMiddleware } from "./middleware/identity";
import { queueCaches } from "./queue";
import { describeError, redactingLogger, SILENT_LOGGER } from "./redact";
import { healthRoutes } from "./routes/health";
import { planRoutes } from "./routes/plans";
import { prRoutes } from "./routes/prs";
import { repoRoutes } from "./routes/repos";
import { sessionRoutes } from "./routes/session";
import type { CoreDeps } from "./types";

/** Where the OpenAPI document is served. */
export const OPENAPI_PATH = "/api/v1/openapi.json";
/** The largest request body the core reads (a plan of 50 targets is a few kilobytes). */
export const MAX_BODY_BYTES = 256 * 1024;

/** The OpenAPI document's top level (the version is the product's). */
export function openApiConfig(version: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "githubai",
      version,
      description:
        "The githubai core: repositories, issues, runs, the PR queue and plans for any GitHub account or organization. Every write is a plan, applied with `confirm: true` and audited with how the request authenticated (`via`: vscode, key, bearer or demo), never with what a client says it is. This API applies a plan for anyone holding a credential that could make the same write anyway; the person's confirm is enforced by the surfaces githubai ships (the web dialog, the VS Code modal, and no MCP tool that applies), not by the API.",
      license: { name: "MIT" },
    },
    security: [{ launchKey: [] }],
  };
}

export function createApp(deps: CoreDeps) {
  const ctx: CoreContext = {
    deps,
    log: redactingLogger(deps.log ?? SILENT_LOGGER, () => ctxSecrets(deps)),
    secrets: () => ctxSecrets(deps),
  };
  const app = router();

  app.onError((error, c) => {
    // The request's own logger also knows its acting token; a request refused before that has only the app's.
    const log = c.get("log") ?? ctx.log;
    const refusal = refusalOf(error);
    if (refusal) {
      if (refusal.status >= 500) log.warn("refused", { code: refusal.code, path: c.req.path });
      return c.json(errorBody(refusal.code, refusal.message, refusal.status, refusal.extra), refusal.status as 400);
    }
    log.error("unexpected error", { path: c.req.path, error: describeError(error, ctx.secrets()) });
    return c.json(errorBody("internal", "the core failed to answer; see its log"), 500);
  });
  app.notFound((c) => c.json(errorBody("not_found", `no route ${c.req.method} ${c.req.path}`), 404));

  app.use("*", secureHeaders(ctx));
  app.use("*", hostGuard(ctx));
  app.use("*", originGuard(ctx));
  app.use(`${API_PREFIX}*`, keyGuard(ctx));
  app.use(
    `${API_PREFIX}*`,
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json(errorBody("bad_request", "the request body is too large", 413), 413),
    }),
  );
  const identities = identityCache();
  const resolveIdentity = identityMiddleware(ctx, identities);
  app.use("/api/v1/*", async (c, next) => {
    if (c.req.path === OPENAPI_PATH) return next();
    return resolveIdentity(c, next);
  });
  app.use("*", async (c, next) => {
    const t0 = Date.now();
    await next();
    ctx.log.debug("request", { method: c.req.method, path: c.req.path, status: c.res.status, ms: Date.now() - t0 });
  });

  app.openAPIRegistry.registerComponent("securitySchemes", "launchKey", {
    type: "apiKey",
    in: "header",
    name: "x-githubai-key",
    description: "The per-launch token `githubai serve` prints in the URL it opens, or the operator's access key",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "githubToken", {
    type: "http",
    scheme: "bearer",
    description: "The person's own GitHub token, in bring-your-own-token mode only",
  });

  const routed = app
    .route("/", healthRoutes(ctx))
    .route("/api/v1", sessionRoutes(ctx))
    .route("/api/v1", repoRoutes(ctx))
    .route("/api/v1", prRoutes(ctx, queueCaches()))
    .route("/api/v1", planRoutes(ctx));
  return routed.doc31(OPENAPI_PATH, () => openApiConfig(deps.version));
}

/** The secrets the core knows outside a request, read live (the CLI may set them after the app is made). */
function ctxSecrets(deps: CoreDeps): string[] {
  return [deps.guards.launchToken, deps.guards.accessKey].filter((s): s is string => typeof s === "string");
}

/** The app's type, for the typed client: `hc<AppType>(base)` in packages/web/src/api/client.ts. */
export type AppType = ReturnType<typeof createApp>;

/** The OpenAPI 3.1 document of an app (the snapshot test, and tooling that wants it without a request). */
export function openApiDocument(app: OpenAPIHono<AppEnv>, version: string) {
  return app.getOpenAPI31Document(openApiConfig(version));
}
