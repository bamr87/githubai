/**
 * What every route module shares: the Hono environment (the acting identity, the surface, the request's logger),
 * the context `createApp` builds once from the host's dependencies, a router factory whose validation failures
 * answer the `ErrorBody`, and helpers for OpenAPI response declarations.
 */
import { ErrorBodySchema, type RateLimit, type TokenKind, type TokenSource, type Via } from "@bamr87/githubai-engine";
import type { GithubClient } from "@bamr87/githubai-github";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { ZodType } from "zod";
import type { CoreError } from "./errors";
import { errorBody, zodSummary } from "./errors";
import type { CoreDeps, Logger } from "./types";

/** Who the core acts as for one request, read from GET /user and cached under the token's digest. */
export interface Identity {
  login: string;
  name: string | null;
  avatar_url: string | null;
  scopes: string[];
  rate: RateLimit | null;
}

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; error: CoreError };

/**
 * The acting token for one request, without the token: the GitHub client made with it, its kind, where it came
 * from and its digest. The value itself stays inside the client's token provider and the request's redactor.
 */
export interface Acting {
  readonly hasToken: boolean;
  readonly kind: TokenKind | null;
  readonly source: TokenSource | null;
  /** SHA-256 of the token, or `anonymous`: the identity and detail caches are keyed by it. */
  readonly digest: string;
  readonly github: GithubClient;
  /** The login and profile; `fresh` reads GET /user again (the session document). */
  identity(opts?: { fresh?: boolean }): Promise<IdentityResult>;
  /** `text` with token shapes, the core's secrets and this request's token replaced: for anything GitHub said. */
  redact(text: string): string;
}

export interface AppVariables {
  acting: Acting;
  via: Via;
  log: Logger;
}

export type AppEnv = { Variables: AppVariables };
export type AppContext = Context<AppEnv>;

/** What `createApp` builds once and hands every route module. */
export interface CoreContext {
  deps: CoreDeps;
  /** The app's logger: every line redacted (token shapes, the launch token, the access key). */
  log: Logger;
  /** The secrets the core knows outside any request (the launch token and the access key), read live. */
  secrets(): string[];
}

/** A validation failure as the `ErrorBody` (400), with where and why but never the value sent. */
export const defaultHook = (
  result: { success: true } | { success: false; error: unknown },
  c: Context,
): Response | undefined => {
  if (result.success) return undefined;
  const error = result.error as { issues?: unknown };
  const message = Array.isArray(error.issues)
    ? zodSummary(result.error as Parameters<typeof zodSummary>[0])
    : "the request is not valid";
  return c.json(errorBody("bad_request", message), 400);
};

/** A router with the core's environment and validation answer. Routes chain onto it so `hc` sees their types. */
export function router(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({ defaultHook });
}

/** An `application/json` response declaration. */
export function json<T extends ZodType>(schema: T, description: string) {
  return { description, content: { "application/json": { schema } } } as const;
}

const ERROR_TEXT: Record<number, string> = {
  400: "The request is not valid (`bad_request`, `confirm_required`)",
  401: "No launch token or access key, or no GitHub token (`unauthorized`)",
  403: "Refused: another origin, no push permission, or a lane (`forbidden`, `no_permission`, `lane_refused`)",
  404: "Not found, or not this login's: another login's plan answers exactly as a missing one (`not_found`)",
  409: "The plan moved, is not pending, or the workspace's write slot is busy (`plan_moved`, `plan_not_pending`, `write_slot_busy`, `text_mismatch`)",
  410: "The plan expired (`plan_expired`)",
  421: "The Host header is not one this core answers (`misdirected`)",
  429: "A cap (a plan's size, the workspace's hourly operations, refused ones included, or a login's pending plans) or GitHub's rate limit (`cap_exceeded`, `rate_limited`), with `retry_after_s`",
  502: "GitHub failed to answer (`github_error`)",
};

/** `ErrorBody` declarations for the statuses a route may answer besides its success. */
export function errors(...statuses: number[]) {
  const out: Record<number, ReturnType<typeof json<typeof ErrorBodySchema>>> = {};
  for (const s of statuses) out[s] = json(ErrorBodySchema, ERROR_TEXT[s] ?? "Refused");
  return out;
}

/** The statuses every authenticated /api/v1 route may answer. */
export const API_ERRORS = [400, 401, 403, 404, 421, 429, 502] as const;
