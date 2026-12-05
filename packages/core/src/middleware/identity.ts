/**
 * The acting token per request (ADR 0007 decision 5, constitution I1 and I4): in bring-your-own-token mode the
 * request's own `Authorization: Bearer` token and nothing else; in every other mode the host's token provider (the
 * operator's `GH_TOKEN`, `GITHUB_TOKEN` or `gh auth token`, or the editor's GitHub session). Demo mode acts with no
 * token at all on the fixture client. The login is read from GET /user and cached for five minutes under the
 * token's SHA-256, never under the token.
 *
 * Ported from hub tools/console/github_link.py `token_source` :132 (as the injected provider) and `status` :372
 * (login, name, avatar, scopes from `x-oauth-scopes`, the rate from `x-ratelimit-*`).
 *
 * The token value lives only in this request's closure (the GitHub client's token provider and the request's
 * redactor); the context carries its kind, source and digest.
 *
 * The audit's `via` is how the request authenticated, derived here from the core's mode, never from a client: the
 * `x-githubai-via` header is ignored, so no client can record its write as made somewhere else.
 */
import type { Mode, TokenSource, Via } from "@bamr87/githubai-engine";
import { isGithubError, tokenDigest, tokenKind } from "@bamr87/githubai-github";
import type { MiddlewareHandler } from "hono";
import { CoreError, githubRefusal } from "../errors";
import type { Acting, AppContext, AppEnv, CoreContext, Identity, IdentityResult } from "../http";
import { redact, redactingLogger } from "../redact";

/** How long a login stays cached under its token's digest. */
export const IDENTITY_TTL_MS = 5 * 60 * 1000;
/** The most identities kept (one per token seen). */
export const IDENTITY_CACHE_MAX = 1000;
/** What a bring-your-own-token bearer may look like: GitHub's token alphabet, of a token's length. */
const BEARER_RX = /^[A-Za-z0-9_.~+/=-]{20,255}$/;

/** The bearer of an `Authorization` header: the scheme's case and surrounding whitespace forgiven. */
export function bearerOf(header: string | undefined): string | null {
  const m = /^\s*(?:bearer|token)\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? (m[1] as string) : null;
}

/**
 * How a request authenticated, for plans and the audit (`ViaSchema`): the VS Code host's bridge (`vscode`), the
 * per-launch token or the operator's access key (`key`, local mode, where the key guard has let it in), the person's
 * own GitHub token (`bearer`, bring-your-own-token) or nothing (`demo`). From the mode alone: the core never reads a
 * client's claim of where it came from.
 */
export function viaOf(mode: Mode): Via {
  switch (mode) {
    case "vscode":
      return "vscode";
    case "byot":
      return "bearer";
    case "demo":
      return "demo";
    default:
      return "key";
  }
}

interface Cached {
  at: number;
  identity: Identity;
}

/** The login cache: by token digest, bounded, oldest out first. */
export function identityCache(max = IDENTITY_CACHE_MAX) {
  const map = new Map<string, Cached>();
  return {
    get(key: string, nowMs: number): Identity | null {
      const hit = map.get(key);
      if (!hit || nowMs - hit.at > IDENTITY_TTL_MS || nowMs < hit.at) return null;
      return hit.identity;
    },
    set(key: string, identity: Identity, nowMs: number): void {
      map.delete(key);
      map.set(key, { at: nowMs, identity });
      while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    get size(): number {
      return map.size;
    },
  };
}
export type IdentityCache = ReturnType<typeof identityCache>;

function noToken(mode: string): CoreError {
  const how =
    mode === "byot"
      ? "connect a GitHub token on the Connect page; it rides this tab's requests only"
      : mode === "vscode"
        ? "sign in to GitHub in VS Code"
        : "set GH_TOKEN or GITHUB_TOKEN, or sign in with `gh auth login`, then restart githubai";
  return new CoreError("unauthorized", `no GitHub token: ${how}`);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

/** Sets `acting`, `via` and the request's redacting logger on every /api/v1 request. */
export function identityMiddleware(ctx: CoreContext, cache: IdentityCache): MiddlewareHandler<AppEnv> {
  const { deps } = ctx;
  return async (c, next) => {
    let token: string | null;
    let source: TokenSource | null;
    if (deps.mode === "byot") {
      const bearer = bearerOf(c.req.header("authorization"));
      if (bearer !== null && !BEARER_RX.test(bearer)) {
        throw new CoreError("unauthorized", "the Authorization bearer is not a GitHub token");
      }
      token = bearer;
      source = bearer ? "request" : null;
    } else if (deps.mode === "demo") {
      token = null;
      source = "demo";
    } else {
      try {
        token = (await deps.tokenProvider()) || null;
      } catch (error) {
        // A provider that fails (no `gh`, a locked keychain) is no token, said by the session; never a 500.
        ctx.log.warn("the token provider failed", { error: error instanceof Error ? error.name : "error" });
        token = null;
      }
      source = token ? (deps.tokenSource?.() ?? null) : null;
    }
    const digest = await tokenDigest(token);
    const github = deps.github(token);
    const secrets = () => [...ctx.secrets(), token];
    const log = redactingLogger(ctx.log, secrets);
    const hasToken = token !== null;
    const acting: Acting = {
      hasToken,
      kind: tokenKind(token),
      source,
      digest,
      github,
      redact: (text) => redact(text, secrets()),
      async identity(opts = {}): Promise<IdentityResult> {
        if (!hasToken && deps.mode !== "demo") return { ok: false, error: noToken(deps.mode) };
        const now = deps.now().getTime();
        if (!opts.fresh) {
          const hit = cache.get(digest, now);
          if (hit) return { ok: true, identity: hit };
        }
        try {
          const res = await github.rest<Record<string, unknown>>("GET", "/user");
          const me = res.data ?? {};
          const login = str(me.login);
          if (!login)
            return { ok: false, error: new CoreError("github_error", "GitHub's answer for /user had no login") };
          const identity: Identity = {
            login,
            name: str(me.name),
            avatar_url: str(me.avatar_url),
            scopes: (res.headers["x-oauth-scopes"] ?? "")
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            rate: res.rate ?? github.rate("core"),
          };
          cache.set(digest, identity, now);
          return { ok: true, identity };
        } catch (error) {
          if (!isGithubError(error)) throw error;
          log.warn("GitHub refused the identity read", { kind: error.kind, status: error.status });
          return { ok: false, error: githubRefusal(error) };
        }
      },
    };
    c.set("acting", acting);
    c.set("via", viaOf(deps.mode));
    c.set("log", log);
    await next();
  };
}

/** The acting login, or the refusal (401 with no token or a refused token). */
export async function requireIdentity(c: AppContext): Promise<Identity> {
  const result = await c.var.acting.identity();
  if (!result.ok) throw result.error;
  return result.identity;
}
